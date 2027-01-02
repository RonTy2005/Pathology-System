const fs = require("fs/promises");
const path = require("path");

const { all, ensureColumn, get, run: databaseRun, transaction } = require("./helpers");
const { switchDatabasePath, getDatabasePath } = require("./connection");
const { hashPassword } = require("../services/authService");
const { DEFAULT_BUSINESS_NAME, DEFAULT_SUPERADMIN_USERNAME, DEFAULT_SUPERADMIN_PASSWORD, PERMISSIONS, ROLES, ROLE_ACCESS_CONTROL_DEFAULTS, ROLE_PERMISSION_DEFAULTS } = require("../config/constants");
const { PATHOLOGY_REPORT_CATALOG } = require("./pathologyReportCatalog");
const { CBC_COMMON_PARAMETERS, CBC_REPORT_TESTS, CBC_STANDARD_ESR_PARAMETER, getCbcVariant } = require("../config/cbc");
const { createPatientPortalToken } = require("../utils/patientPortal");
const { getCanonicalSchemaTargetForLegacyTest, getFallbackReportParameters } = require("../services/reportSchemaService");
const { repairKnownCombinationSchemas } = require("../services/reportCombinationRepair");
const { repairCellReportSchemas } = require("../services/cellReportService");
const { getTestDepartmentRole } = require("../services/testAssignmentService");
const { parseSimpleReferenceLimits } = require('../utils/resultCalculations');

function buildNow() {
  return new Date().toISOString();
}

// Catalogue/configuration migrations run against databases created by many
// earlier app versions. Some of those records carry the current catalogue code
// under an old display name. During initialization only, reuse that existing
// test so a unique-code conflict cannot prevent the server from starting.
async function run(sql, params = []) {
  try {
    return await databaseRun(sql, params);
  } catch (error) {
    const columnsMatch = /\bINSERT(?:\s+OR\s+\w+)?\s+INTO\s+tests\s*\(([^)]+)\)/i.exec(String(sql || ""));
    const isCodeCollision = /UNIQUE constraint failed:\s*tests\.code/i.test(String(error.message || ""))
      && Boolean(columnsMatch);
    if (!isCodeCollision) throw error;

    const columns = columnsMatch ? columnsMatch[1].split(",").map((column) => column.trim().replace(/["`\[\]]/g, "").toLowerCase()) : [];
    const codeIndex = columns.indexOf("code");
    const conflictingCode = codeIndex >= 0 ? String(params[codeIndex] || "").trim() : "";
    if (!conflictingCode) throw error;

    const existing = await get(
      "SELECT id FROM tests WHERE LOWER(code) = LOWER(?) ORDER BY id ASC LIMIT 1",
      [conflictingCode]
    );
    if (!existing) throw error;
    console.warn(`Reusing legacy test code ${conflictingCode} during catalogue migration.`);
    return { id: existing.id, changes: 0, reusedExistingTest: true };
  }
}

async function createTables() {
  await run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT NOT NULL,
      full_name TEXT,
      employee_code TEXT,
      joining_date TEXT,
      employment_title TEXT,
      permissions TEXT,
      access_controls TEXT,
      diagnostic_modalities TEXT,
      profile_image TEXT,
      id_card_updated_at TEXT,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await ensureColumn("users", "full_name", "TEXT");
  await ensureColumn("users", "employee_code", "TEXT");
  await ensureColumn("users", "joining_date", "TEXT");
  await ensureColumn("users", "employment_title", "TEXT");
  await ensureColumn("users", "permissions", "TEXT");
  await ensureColumn("users", "access_controls", "TEXT");
  await ensureColumn("users", "diagnostic_modalities", "TEXT");
  await ensureColumn("users", "profile_image", "TEXT");
  await ensureColumn("users", "password_changed_at", "TEXT");
  await ensureColumn("users", "id_card_updated_at", "TEXT");
  await ensureColumn("users", "active", "INTEGER DEFAULT 1");
  await ensureColumn("users", "created_at", "TEXT");
  await run(`CREATE TABLE IF NOT EXISTS user_password_vault (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    password_hash TEXT NOT NULL,
    encrypted_password TEXT NOT NULL
  )`);

  // Sessions are stored in the local server database so a normal server
  // restart does not force every workstation back to the login screen.
  await run(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  await run("CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id)");

  await run(`
    CREATE TABLE IF NOT EXISTS app_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS business_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      business_name TEXT NOT NULL,
      facility_type TEXT,
      address TEXT,
      phone TEXT,
      email TEXT,
      registration_no TEXT,
      patient_portal_base_url TEXT,
      diagnostic_website_available INTEGER NOT NULL DEFAULT 1,
      online_ids_enabled INTEGER NOT NULL DEFAULT 1,
      business_opening_time TEXT,
      business_closing_time TEXT,
      business_logo_data_url TEXT,
      setup_completed INTEGER NOT NULL DEFAULT 0,
      subscription_expires_on TEXT,
      subscription_updated_by INTEGER,
      subscription_updated_at TEXT,
      letterhead_data_url TEXT,
      default_report_includes_letterhead INTEGER NOT NULL DEFAULT 1,
      report_header_space_mm INTEGER NOT NULL DEFAULT 0,
      report_footer_space_mm INTEGER NOT NULL DEFAULT 0,
      report_doctor_name TEXT,
      report_doctor_qualification TEXT,
      report_doctor_registration_no TEXT,
      report_doctor_signature_data_url TEXT,
      additional_report_doctors_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await ensureColumn("business_settings", "facility_type", "TEXT");
  await ensureColumn("business_settings", "address", "TEXT");
  await ensureColumn("business_settings", "phone", "TEXT");
  await ensureColumn("business_settings", "email", "TEXT");
  await ensureColumn("business_settings", "registration_no", "TEXT");
  await ensureColumn("business_settings", "patient_portal_base_url", "TEXT");
  // Existing installations use their saved public website/tunnel URL. Default
  // this migration to "available" so an app update never changes QR routing.
  await ensureColumn("business_settings", "diagnostic_website_available", "INTEGER NOT NULL DEFAULT 1");
  await ensureColumn("business_settings", "online_ids_enabled", "INTEGER NOT NULL DEFAULT 1");
  await ensureColumn("business_settings", "business_opening_time", "TEXT");
  await ensureColumn("business_settings", "business_closing_time", "TEXT");
  await ensureColumn("business_settings", "business_logo_data_url", "TEXT");
  await ensureColumn("business_settings", "setup_completed", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn("business_settings", "subscription_expires_on", "TEXT");
  await ensureColumn("business_settings", "subscription_updated_by", "INTEGER");
  await ensureColumn("business_settings", "subscription_updated_at", "TEXT");
  await ensureColumn("business_settings", "letterhead_data_url", "TEXT");
  await ensureColumn("business_settings", "default_report_includes_letterhead", "INTEGER NOT NULL DEFAULT 1");
  await ensureColumn("business_settings", "report_header_space_mm", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn("business_settings", "report_footer_space_mm", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn("business_settings", "report_doctor_name", "TEXT");
  await ensureColumn("business_settings", "report_doctor_category", "TEXT NOT NULL DEFAULT 'blood'");
  await ensureColumn("business_settings", "report_doctor_qualification", "TEXT");
  await ensureColumn("business_settings", "report_doctor_registration_no", "TEXT");
  await ensureColumn("business_settings", "report_doctor_signature_data_url", "TEXT");
  await ensureColumn("business_settings", "additional_report_doctors_json", "TEXT NOT NULL DEFAULT '[]'");
  await run(
    "INSERT OR IGNORE INTO business_settings (id, business_name) VALUES (1, ?)",
    [DEFAULT_BUSINESS_NAME]
  );

  await run(`
    CREATE TABLE IF NOT EXISTS doctors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT,
      specialization TEXT,
      commission_percent REAL DEFAULT 0,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await ensureColumn("doctors", "commission_rules", "TEXT");

  await run(`
    CREATE TABLE IF NOT EXISTS patients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      age INTEGER,
      gender TEXT,
      phone TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_patients_name_phone ON patients(name COLLATE NOCASE, phone, id)');

  await run(`
    CREATE TABLE IF NOT EXISTS associates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      associate_code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      associate_type TEXT NOT NULL DEFAULT 'collector',
      phone TEXT,
      commission_percent REAL DEFAULT 60,
      notes TEXT,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await ensureColumn("associates", "commission_percent", "REAL DEFAULT 0");

  await run(`CREATE TABLE IF NOT EXISTS collector_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    collection_fee_paise INTEGER CHECK (collection_fee_paise IS NULL OR collection_fee_paise >= 0),
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await run('INSERT OR IGNORE INTO collector_settings (id) VALUES (1)');
  await run(`CREATE TABLE IF NOT EXISTS cloud_collector_identity (
    associate_id INTEGER PRIMARY KEY REFERENCES associates(id),
    source_associate_key TEXT NOT NULL UNIQUE
  )`);
  await run(`CREATE TABLE IF NOT EXISTS online_associate_links (
    associate_id INTEGER PRIMARY KEY REFERENCES associates(id), online_username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    audit_user_id INTEGER NOT NULL UNIQUE REFERENCES users(id), sync_status TEXT NOT NULL DEFAULT 'pending' CHECK(sync_status IN ('pending','active'))
  )`);

  await run(`CREATE TABLE IF NOT EXISTS retired_online_links (
    source_associate_key TEXT PRIMARY KEY, associate_id INTEGER NOT NULL REFERENCES associates(id),
    user_id INTEGER NOT NULL, role TEXT NOT NULL, pending_username TEXT COLLATE NOCASE
  )`);
  await run(`CREATE INDEX IF NOT EXISTS retired_online_users ON retired_online_links(user_id,role)`);
  await run(`CREATE TABLE IF NOT EXISTS associate_login_changes (
    associate_id INTEGER PRIMARY KEY REFERENCES online_associate_links(associate_id) ON DELETE CASCADE,
    request_id TEXT NOT NULL UNIQUE, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT, conflict INTEGER NOT NULL DEFAULT 0
  )`);
  await run(`CREATE TABLE IF NOT EXISTS associate_online_requests (
    associate_id INTEGER PRIMARY KEY REFERENCES online_associate_links(associate_id),
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','conflict'))
  )`);

  // Collector access is separate from the employee's offline login. Existing
  // links are retained; new collector records are created automatically.
  await run(`CREATE TABLE IF NOT EXISTS staff_collector_links (
    staff_user_id INTEGER PRIMARY KEY REFERENCES users(id),
    associate_id INTEGER NOT NULL UNIQUE REFERENCES associates(id),
    collector_username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    online_status TEXT NOT NULL DEFAULT 'pending' CHECK (online_status IN ('pending')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  const collectorsWithoutCloudIdentity = await all(`SELECT s.associate_id FROM staff_collector_links s
    LEFT JOIN cloud_collector_identity c ON c.associate_id = s.associate_id WHERE c.associate_id IS NULL`);
  for (const collector of collectorsWithoutCloudIdentity) {
    await run('INSERT OR IGNORE INTO cloud_collector_identity(associate_id, source_associate_key) VALUES (?, ?)',
      [collector.associate_id, require('node:crypto').randomUUID()]);
  }
  await run('DROP TRIGGER IF EXISTS users_collector_username_insert');
  await run('DROP TRIGGER IF EXISTS users_collector_username_update');
  await run('DROP TRIGGER IF EXISTS collector_username_staff_insert');
  await run(`CREATE TABLE IF NOT EXISTS collector_online_requests (
    staff_user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    associate_id INTEGER NOT NULL UNIQUE REFERENCES associates(id),
    source_associate_key TEXT NOT NULL UNIQUE,
    collector_username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'conflict')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await run(`CREATE TABLE IF NOT EXISTS collector_password_vault (
    staff_user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    password_hash TEXT NOT NULL,
    encrypted_password TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS cloud_management_settings (
    id INTEGER PRIMARY KEY CHECK (id=1),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1))
  )`);
  await run('INSERT OR IGNORE INTO cloud_management_settings(id,enabled) VALUES (1,0)');

  await run(`CREATE TABLE IF NOT EXISTS online_collection_assignees (
    username TEXT PRIMARY KEY COLLATE NOCASE, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('agent','associate'))
  )`);
  await run(`CREATE TABLE IF NOT EXISTS collection_requests (
    request_id TEXT PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), patient_json TEXT NOT NULL,
    assignee_username TEXT NOT NULL, assignee_role TEXT NOT NULL CHECK(assignee_role IN ('agent','associate')),
    status TEXT NOT NULL CHECK(status IN ('assigned','accepted','billed')), sync_status TEXT NOT NULL CHECK(sync_status IN ('pending','applied')),
    created_at INTEGER NOT NULL, created_by INTEGER REFERENCES users(id)
  )`);

  await run(`
    CREATE TABLE IF NOT EXISTS tests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      code TEXT UNIQUE,
      category TEXT,
      sample_type TEXT,
      price REAL NOT NULL DEFAULT 0,
      turnaround_hours INTEGER DEFAULT 24,
      report_body TEXT,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await ensureColumn("tests", "report_body", "TEXT");
  await ensureColumn("tests", "default_report_body", "TEXT");

  await run(`
    CREATE TABLE IF NOT EXISTS test_parameters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      test_id INTEGER NOT NULL,
      parameter_name TEXT NOT NULL,
      unit TEXT,
      normal_range TEXT,
      reference_value_customized INTEGER NOT NULL DEFAULT 0,
      entry_mode TEXT NOT NULL DEFAULT 'manual',
      calculation_formula TEXT,
      calculation_precision INTEGER DEFAULT 2,
      display_order INTEGER DEFAULT 1,
      FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE CASCADE
    )
  `);

  await ensureColumn("test_parameters", "entry_mode", "TEXT NOT NULL DEFAULT 'manual'");
  await ensureColumn("test_parameters", "calculation_formula", "TEXT");
  await ensureColumn("test_parameters", "calculation_precision", "INTEGER DEFAULT 2");
  await ensureColumn("test_parameters", "reference_value_customized", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn("test_parameters", "bold_lower_limit", "REAL");
  await ensureColumn("test_parameters", "bold_upper_limit", "REAL");

  await run(`CREATE TABLE IF NOT EXISTS test_result_defaults (
    test_id INTEGER NOT NULL,
    parameter_name TEXT NOT NULL COLLATE NOCASE,
    default_value TEXT NOT NULL,
    PRIMARY KEY (test_id, parameter_name),
    FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE CASCADE
  )`);

  await run(`
    CREATE TABLE IF NOT EXISTS test_bundle_items (
      bundle_test_id INTEGER NOT NULL,
      component_test_id INTEGER NOT NULL,
      display_order INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (bundle_test_id, component_test_id),
      FOREIGN KEY (bundle_test_id) REFERENCES tests(id) ON DELETE CASCADE,
      FOREIGN KEY (component_test_id) REFERENCES tests(id) ON DELETE CASCADE
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_no TEXT UNIQUE NOT NULL,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER,
      subtotal REAL NOT NULL DEFAULT 0,
      discount REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      amount_paid REAL NOT NULL DEFAULT 0,
      amount_due REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL,
      payment_status TEXT NOT NULL,
      associate_id INTEGER,
      associate_label TEXT,
      sample_source TEXT DEFAULT 'lab',
      patient_portal_token TEXT,
      status TEXT NOT NULL DEFAULT 'registered',
      created_by INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (patient_id) REFERENCES patients(id),
      FOREIGN KEY (doctor_id) REFERENCES doctors(id),
      FOREIGN KEY (associate_id) REFERENCES associates(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    )
  `);

  await ensureColumn("visits", "associate_id", "INTEGER");
  await ensureColumn("visits", "associate_label", "TEXT");
  await ensureColumn("visits", "sample_source", "TEXT DEFAULT 'lab'");
  await ensureColumn("visits", "collection_fee", "REAL NOT NULL DEFAULT 0");
  await ensureColumn("visits", "collection_address", "TEXT");
  await ensureColumn("visits", "draft_report_dates", "TEXT");
  await ensureColumn("visits", "patient_portal_token", "TEXT");
  await run("CREATE UNIQUE INDEX IF NOT EXISTS idx_visits_patient_portal_token ON visits(patient_portal_token)");
  await run("CREATE INDEX IF NOT EXISTS idx_visits_patient_id ON visits(patient_id, id)");

  const visitsWithoutPortalToken = await all(
    "SELECT id FROM visits WHERE COALESCE(patient_portal_token, '') = ''"
  );
  for (const visit of visitsWithoutPortalToken) {
    await run("UPDATE visits SET patient_portal_token = ? WHERE id = ?", [
      createPatientPortalToken(),
      visit.id,
    ]);
  }

  await run(`
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_date TEXT NOT NULL,
      amount REAL NOT NULL,
      payment_mode TEXT NOT NULL DEFAULT 'cash',
      category TEXT,
      vendor_id INTEGER,
      paid_from TEXT DEFAULT 'reception',
      notes TEXT,
      created_by INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (created_by) REFERENCES users(id),
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS vendors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact_person TEXT,
      phone TEXT,
      category TEXT,
      notes TEXT,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await ensureColumn("expenses", "vendor_id", "INTEGER");

  await run(`
    CREATE TABLE IF NOT EXISTS daily_account_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_date TEXT NOT NULL,
      submitted_by INTEGER NOT NULL,
      cash_expected REAL DEFAULT 0,
      online_expected REAL DEFAULT 0,
      total_expected REAL DEFAULT 0,
      cash_counted REAL DEFAULT 0,
      online_counted REAL DEFAULT 0,
      cash_variance REAL DEFAULT 0,
      online_variance REAL DEFAULT 0,
      total_variance REAL DEFAULT 0,
      notes TEXT,
      submitted_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (submitted_by) REFERENCES users(id)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS visit_tests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_id INTEGER NOT NULL,
      test_id INTEGER,
      assigned_to INTEGER,
      status TEXT NOT NULL DEFAULT 'pending',
      result_entered_at TEXT,
      finalized_at TEXT,
      FOREIGN KEY (visit_id) REFERENCES visits(id) ON DELETE CASCADE,
      FOREIGN KEY (test_id) REFERENCES tests(id),
      FOREIGN KEY (assigned_to) REFERENCES users(id)
    )
  `);

  await ensureColumn("visit_tests", "scan_done", "INTEGER DEFAULT 0");
  await ensureColumn("visit_tests", "is_outside", "INTEGER DEFAULT 0");
  await ensureColumn("visit_tests", "external_lab_name", "TEXT");
  await ensureColumn("visit_tests", "custom_test_name", "TEXT");
  await ensureColumn("visit_tests", "custom_test_price", "REAL");
  await ensureColumn("visit_tests", "cbc_differential_json", "TEXT NOT NULL DEFAULT '{}'");
  await ensureColumn("visit_tests", "additional_report_text", "TEXT NOT NULL DEFAULT ''");
  await ensureColumn("visit_tests", "additional_report_rows_json", "TEXT NOT NULL DEFAULT '[]'");
  await ensureColumn("visit_tests", "additional_report_blocks_json", "TEXT");

  // Reusable, test-specific phrases and optional investigation rows entered
  // during result entry.  They are intentionally separate from a patient's
  // report, so a technician can reuse an approved phrase on the next CBC (or
  // another matching test) while still editing it for the current patient.
  await run(`
    CREATE TABLE IF NOT EXISTS report_addition_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      test_id INTEGER NOT NULL,
      content_type TEXT NOT NULL CHECK(content_type IN ('text', 'row')),
      content TEXT NOT NULL,
      usage_count INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(test_id, content_type, content),
      FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE CASCADE
    )
  `);
  await run("CREATE INDEX IF NOT EXISTS idx_report_addition_templates_test ON report_addition_templates(test_id, content_type, usage_count DESC, updated_at DESC)");
  await seedReportAdditionTemplatesFromExistingResults();

  await run(`
    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_id INTEGER UNIQUE NOT NULL,
      report_no TEXT UNIQUE NOT NULL,
      generated_by INTEGER NOT NULL,
      generated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      finalized INTEGER DEFAULT 0,
      finalized_at TEXT,
      technician_print_count INTEGER DEFAULT 0,
      admin_print_count INTEGER DEFAULT 0,
      last_printed_by INTEGER,
      last_printed_at TEXT,
      FOREIGN KEY (visit_id) REFERENCES visits(id) ON DELETE CASCADE,
      FOREIGN KEY (generated_by) REFERENCES users(id),
      FOREIGN KEY (last_printed_by) REFERENCES users(id)
    )
  `);

  await ensureColumn("reports", "finalized_at", "TEXT");
  await ensureColumn("reports", "display_received_at", "TEXT");
  await ensureColumn("reports", "display_reported_at", "TEXT");

  await run(`
    CREATE TABLE IF NOT EXISTS report_user_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      report_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      print_count INTEGER DEFAULT 0,
      edit_count INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(report_id, user_id),
      FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS bill_user_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      print_count INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(visit_id, user_id),
      FOREIGN KEY (visit_id) REFERENCES visits(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_test_id INTEGER NOT NULL,
      parameter_name TEXT NOT NULL,
      value TEXT,
      unit TEXT,
      normal_range TEXT,
      reference_value_customized INTEGER NOT NULL DEFAULT 0,
      entry_mode TEXT NOT NULL DEFAULT 'manual',
      entered_by INTEGER NOT NULL,
      entered_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (visit_test_id) REFERENCES visit_tests(id) ON DELETE CASCADE,
      FOREIGN KEY (entered_by) REFERENCES users(id)
    )
  `);
  await ensureColumn("results", "entry_mode", "TEXT NOT NULL DEFAULT 'manual'");
  await ensureColumn("results", "include_in_report", "INTEGER NOT NULL DEFAULT 1");
  await ensureColumn("results", "value_bold", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn("results", "auto_bold", "INTEGER NOT NULL DEFAULT 0");
  await ensureColumn("results", "range_direction", "TEXT");
  await ensureColumn("results", "reference_value_customized", "INTEGER NOT NULL DEFAULT 0");
  await run("CREATE INDEX IF NOT EXISTS idx_visit_tests_visit_order ON visit_tests(visit_id, id)");
  await run("CREATE INDEX IF NOT EXISTS idx_visit_tests_test_id ON visit_tests(test_id, id)");
  await run("CREATE INDEX IF NOT EXISTS idx_results_visit_test_id_id ON results(visit_test_id, id DESC)");

  // One current uploaded document per CT/USG/MRI study. Keeping the file with
  // its visit test prevents reports from being mixed between patients.
  await run(`
    CREATE TABLE IF NOT EXISTS imaging_report_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_test_id INTEGER UNIQUE NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_data BLOB NOT NULL,
      file_size INTEGER NOT NULL,
      uploaded_by INTEGER NOT NULL,
      uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (visit_test_id) REFERENCES visit_tests(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id)
    )
  `);

  // Typed reports are kept separately from uploaded PDF/image reports.  A
  // radiology technician may draft and print a report inside LabShield while
  // another centre may still prefer uploading a signed external document.
  await run(`
    CREATE TABLE IF NOT EXISTS imaging_text_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_test_id INTEGER UNIQUE NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      report_text TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      created_by INTEGER NOT NULL,
      updated_by INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      finalized_at TEXT,
      FOREIGN KEY (visit_test_id) REFERENCES visit_tests(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id),
      FOREIGN KEY (updated_by) REFERENCES users(id)
    )
  `);
  await ensureColumn("imaging_text_reports", "report_doctor_json", "TEXT");
  await ensureColumn("imaging_text_reports", "display_received_at", "TEXT");
  await ensureColumn("imaging_text_reports", "display_reported_at", "TEXT");

  await run(`
    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      meta TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_logs_entity_id ON logs(entity_type, entity_id, id DESC)');
  await run('CREATE INDEX IF NOT EXISTS idx_logs_action_entity_id ON logs(action, entity_type, entity_id, id)');
  await run('CREATE INDEX IF NOT EXISTS idx_logs_created_at_id ON logs(created_at, id)');
  await run('CREATE INDEX IF NOT EXISTS idx_logs_user_id ON logs(user_id, id DESC)');

  await run(`
    CREATE TABLE IF NOT EXISTS salary_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      payment_month TEXT NOT NULL,
      salary_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL DEFAULT 0,
      is_paid INTEGER DEFAULT 0,
      payment_date TEXT,
      payment_mode TEXT DEFAULT 'cash',
      notes TEXT,
      created_by INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id),
      UNIQUE(user_id, payment_month)
    )
  `);

  await ensureColumn("salary_payments", "user_id", "INTEGER NOT NULL");
  await ensureColumn("salary_payments", "payment_month", "TEXT NOT NULL");
  await ensureColumn("salary_payments", "salary_amount", "REAL NOT NULL DEFAULT 0");
  await ensureColumn("salary_payments", "paid_amount", "REAL DEFAULT 0");
  await ensureColumn("salary_payments", "is_paid", "INTEGER DEFAULT 0");
  await ensureColumn("salary_payments", "payment_date", "TEXT");
  await ensureColumn("salary_payments", "payment_mode", "TEXT DEFAULT 'cash'");
  await ensureColumn("salary_payments", "notes", "TEXT");
  await ensureColumn("salary_payments", "created_by", "INTEGER NOT NULL");
  await ensureColumn("salary_payments", "created_at", "TEXT DEFAULT CURRENT_TIMESTAMP");
  await ensureColumn("salary_payments", "updated_at", "TEXT DEFAULT CURRENT_TIMESTAMP");
 
  await run(`
    CREATE TABLE IF NOT EXISTS associate_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      associate_id INTEGER NOT NULL,
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL,
      payment_mode TEXT NOT NULL DEFAULT 'cash',
      notes TEXT,
      created_by INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (associate_id) REFERENCES associates(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id)
    )
  `);
}

async function seedReportAdditionTemplatesFromExistingResults() {
  const historicalEntries = await all(`
    SELECT test_id, additional_report_text, additional_report_rows_json, additional_report_blocks_json
    FROM visit_tests
    WHERE test_id IS NOT NULL
      AND (TRIM(COALESCE(additional_report_text, '')) <> ''
           OR TRIM(COALESCE(additional_report_rows_json, '')) NOT IN ('', '[]'))
  `);

  for (const entry of historicalEntries) {
    const templates = new Map();
    let blocks;
    try { blocks = JSON.parse(entry.additional_report_blocks_json); } catch { blocks = null; }
    const notes = Array.isArray(blocks) ? blocks.map(block => block?.text) : [entry.additional_report_text];
    for (const note of notes) {
      const text = String(note || "").trim();
      if (text) templates.set(`text:${text}`, ["text", text]);
    }

    let rows = [];
    try { rows = JSON.parse(entry.additional_report_rows_json || "[]"); } catch { rows = []; }
    for (const row of Array.isArray(rows) ? rows : []) {
      const normalized = {
        investigation: String(row?.investigation || "").trim(),
        result: String(row?.result || "").trim(),
        referenceValue: String(row?.referenceValue || "").trim(),
        unit: String(row?.unit || "").trim(),
      };
      if (Object.values(normalized).some(Boolean)) {
        const content = JSON.stringify(normalized);
        templates.set(`row:${content}`, ["row", content]);
      }
    }

    for (const [contentType, content] of templates.values()) {
      await run(
        `INSERT OR IGNORE INTO report_addition_templates (test_id, content_type, content)
         VALUES (?, ?, ?)`,
        [entry.test_id, contentType, content],
      );
    }
  }
}

async function seedAdmin() {
  let admin = await get("SELECT * FROM users WHERE username = ?", [DEFAULT_SUPERADMIN_USERNAME]);
  const isLegacyDefaultAdmin = !admin;

  if (!admin) {
    admin = await get("SELECT * FROM users WHERE username = ?", ["admin"]);
  }

  if (!admin) {
    await run(
      `INSERT INTO users (username, password, role, full_name, employee_code, permissions, access_controls, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        DEFAULT_SUPERADMIN_USERNAME,
        hashPassword(DEFAULT_SUPERADMIN_PASSWORD),
        ROLES.SUPERADMIN,
        "System Super Admin",
        "EMP-ADMIN-001",
        JSON.stringify(ROLE_PERMISSION_DEFAULTS[ROLES.SUPERADMIN]),
        JSON.stringify(ROLE_ACCESS_CONTROL_DEFAULTS[ROLES.SUPERADMIN]),
        1,
        buildNow(),
      ]
    );
    return;
  }

  // Migrate installations that still use the previous default account.
  if (isLegacyDefaultAdmin) {
    await run(
      `UPDATE users
       SET username = ?, password = ?, role = ?, permissions = ?, access_controls = ?, active = 1
       WHERE id = ?`,
      [
        DEFAULT_SUPERADMIN_USERNAME,
        hashPassword(DEFAULT_SUPERADMIN_PASSWORD),
        ROLES.SUPERADMIN,
        JSON.stringify(ROLE_PERMISSION_DEFAULTS[ROLES.SUPERADMIN]),
        JSON.stringify(ROLE_ACCESS_CONTROL_DEFAULTS[ROLES.SUPERADMIN]),
        admin.id,
      ]
    );
    return;
  }

  // One-time upgrade of the established default account. Once upgraded, future
  // startups leave any later password changes untouched.
  if (admin.role !== ROLES.SUPERADMIN) {
    await run(
      "UPDATE users SET role = ?, password = ?, permissions = ?, access_controls = ? WHERE id = ?",
      [
        ROLES.SUPERADMIN,
        hashPassword(DEFAULT_SUPERADMIN_PASSWORD),
        JSON.stringify(ROLE_PERMISSION_DEFAULTS[ROLES.SUPERADMIN]),
        JSON.stringify(ROLE_ACCESS_CONTROL_DEFAULTS[ROLES.SUPERADMIN]),
        admin.id,
      ]
    );
  }

  if (!String(admin.password).includes(":")) {
    await run("UPDATE users SET password = ? WHERE id = ?", [
      hashPassword(admin.password),
      admin.id,
    ]);
  }

  if (!admin.permissions) {
    await run("UPDATE users SET permissions = ? WHERE id = ?", [
      JSON.stringify(ROLE_PERMISSION_DEFAULTS[ROLES.SUPERADMIN]),
      admin.id,
    ]);
  }

  if (!admin.access_controls) {
    await run("UPDATE users SET access_controls = ? WHERE id = ?", [
      JSON.stringify(ROLE_ACCESS_CONTROL_DEFAULTS[ROLES.SUPERADMIN]),
      admin.id,
    ]);
  }

  if (!admin.employee_code) {
    await run("UPDATE users SET employee_code = ? WHERE id = ?", ["EMP-ADMIN-001", admin.id]);
  }
}

async function seedDoctors() {
  const row = await get("SELECT COUNT(*) AS count FROM doctors");
  if (row.count > 0) {
    return;
  }

  const doctors = [
    ["Dr. Meera Sharma", "9876543210", "General Physician", 10],
    ["Dr. Arvind Rao", "9876501234", "Diabetology", 12],
    ["Dr. Kavya Nair", "9811102233", "Cardiology", 8],
  ];

  for (const doctor of doctors) {
    await run(
      `INSERT INTO doctors (name, phone, specialization, commission_percent, active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [...doctor, buildNow()]
    );
  }
}

async function seedTests() {
  const row = await get("SELECT COUNT(*) AS count FROM tests");
  if (row.count > 0) {
    return;
  }

  const tests = [
    {
      name: "CBC (Complete Blood Count)",
      code: "CBC",
      category: "Hematology",
      sampleType: "Whole Blood",
      price: 350,
      turnaroundHours: 8,
      parameters: [
        ["Hemoglobin", "g/dL", "13.0 - 17.0", 1],
        ["Total WBC Count", "/cumm", "4000 - 11000", 2],
        ["Platelet Count", "cumm", "150000 - 410000", 3],
      ],
    },
    {
      name: "Fasting Blood Sugar",
      code: "FBS",
      category: "Biochemistry",
      sampleType: "Serum",
      price: 120,
      turnaroundHours: 4,
      parameters: [["Glucose", "mg/dL", "70 - 99", 1]],
    },
    {
      name: "Lipid Profile",
      code: "LIPID",
      category: "Biochemistry",
      sampleType: "Serum",
      price: 650,
      turnaroundHours: 10,
      parameters: [
        ["Total Cholesterol", "mg/dL", "< 200", 1],
        ["Triglycerides", "mg/dL", "< 150", 2],
        ["HDL Cholesterol", "mg/dL", "> 40", 3],
        ["HDL : VLDL Ratio", "Ratio", "Calculated: HDL Cholesterol / VLDL Cholesterol", 4],
      ],
    },
  ];

  for (const test of tests) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        test.name,
        test.code,
        test.category,
        test.sampleType,
        test.price,
        test.turnaroundHours,
        buildNow(),
      ]
    );

    for (const parameter of test.parameters) {
      await run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
         VALUES (?, ?, ?, ?, ?)`,
        [created.id, ...parameter]
      );
    }
  }
}

async function seedAssociates() {
  const row = await get("SELECT COUNT(*) AS count FROM associates");
  if (row.count > 0) {
    return;
  }

  const associates = [
    ["ASC-COL-001", "Ravi Collection Center", "collector", "9876500001", "Morning pickup route"],
    ["ASC-COL-002", "Seema Home Collection", "collector", "9876500002", "Home sample collection"],
  ];

  for (const associate of associates) {
    await run(
      `INSERT INTO associates (associate_code, name, associate_type, phone, notes, active, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [...associate, buildNow()]
    );
  }
}

async function seedPathologyReportCatalog() {
  for (const test of PATHOLOGY_REPORT_CATALOG) {
    // Older installations can already contain the same catalogue code under a
    // differently-spelled name.  The code is unique, so treating either match
    // as an existing record keeps startup non-destructive and idempotent.
    const existing = await get(
      `SELECT id FROM tests
       WHERE LOWER(name) = LOWER(?)
          OR (TRIM(COALESCE(code, '')) <> '' AND LOWER(code) = LOWER(?))
       ORDER BY id ASC LIMIT 1`,
      [test.name, test.code]
    );
    if (existing) continue;

    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)` ,
      [test.name, test.code, test.category, test.sampleType, test.turnaroundHours, buildNow()]
    );

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [created.id, "Result", "", ""]
    );
  }

  const misspelledCalcitonin = await get("SELECT id FROM tests WHERE LOWER(name) = ?", ["calsitonin"]);
  const calcitonin = await get("SELECT id FROM tests WHERE LOWER(name) = ?", ["calcitonin"]);
  if (misspelledCalcitonin && !calcitonin) {
    await run("UPDATE tests SET name = ? WHERE id = ?", ["Calcitonin", misspelledCalcitonin.id]);
  }
}

async function ensureRtPcrTestConfiguration() {
  let rtPcrTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["RT-PCR"]
  );

  if (!rtPcrTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["RT-PCR", "PF008", "Molecular", "Nasopharyngeal / Oropharyngeal Swab", 24, buildNow()]
    );
    rtPcrTest = { id: created.id };
  }

  await run(
    "UPDATE tests SET code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
    ["PF008", "Molecular", "Nasopharyngeal / Oropharyngeal Swab", 24, rtPcrTest.id]
  );

  const resultParameter = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [rtPcrTest.id, "SARS-CoV-2 (COVID-19) Qualitative"]
  ) || await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [rtPcrTest.id, "Result"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [rtPcrTest.id]
  );

  if (resultParameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = '', normal_range = '', display_order = 1
       WHERE id = ?`,
      ["SARS-CoV-2 (COVID-19) Qualitative", resultParameter.id]
    );
    return;
  }

  await run(
    `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
     VALUES (?, ?, '', '', 1)`,
    [rtPcrTest.id, "SARS-CoV-2 (COVID-19) Qualitative"]
  );
}

async function ensureTpmtGenotypingTestConfiguration() {
  let tpmtTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Thiopurine Methyltransferase (TPMT)"]
  ) || await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Thiopurine Methyltransferase (TPMT) Genotyping"]
  );

  if (!tpmtTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Thiopurine Methyltransferase (TPMT)", "PF010", "Genetics", "Blood", 168, buildNow()]
    );
    tpmtTest = { id: created.id };
  }

  await run(
    "UPDATE tests SET name = ?, code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
    ["Thiopurine Methyltransferase (TPMT)", "PF010", "Genetics", "Blood", 168, tpmtTest.id]
  );

  const parameters = [
    "TPMT*1 wild type",
    "TPMT*2 G238C",
    "TPMT*3A G460A and A719G",
    "TPMT*3B G460A",
    "TPMT*3C A719G",
  ];

  for (const [index, parameterName] of parameters.entries()) {
    let parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [tpmtTest.id, parameterName]
    );

    if (!parameter && index === 0) {
      parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [tpmtTest.id, "Result"]
      );
    }

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = '', normal_range = '', display_order = ?
         WHERE id = ?`,
        [parameterName, index + 1, parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, '', '', ?)`,
      [tpmtTest.id, parameterName, index + 1]
    );
  }
}

async function ensureCysticFibrosisNewbornScreenTestConfiguration() {
  let cysticFibrosisTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Cystic Fibrosis (CF), Newborn, Screen"]
  );

  if (!cysticFibrosisTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Cystic Fibrosis (CF), Newborn, Screen", "PF066", "Newborn Screening", "Blood", 168, buildNow()]
    );
    cysticFibrosisTest = { id: created.id };
  }

  await run(
    "UPDATE tests SET code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
    ["PF066", "Newborn Screening", "Blood", 168, cysticFibrosisTest.id]
  );

  const parameter = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [cysticFibrosisTest.id, "Immunoreactive Trypsinogen (IRT)"]
  ) || await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [cysticFibrosisTest.id, "Result"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [cysticFibrosisTest.id]
  );

  if (parameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["Immunoreactive Trypsinogen (IRT)", "ng/mL", "< 65.00", parameter.id]
    );
    return;
  }

  await run(
    `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
     VALUES (?, ?, ?, ?, 1)`,
    [cysticFibrosisTest.id, "Immunoreactive Trypsinogen (IRT)", "ng/mL", "< 65.00"]
  );
}

async function ensureKftTestConfiguration() {
  let kftTests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (LOWER(?), LOWER(?), LOWER(?))
     ORDER BY id ASC`,
    [
      "Kidney Function Test (KFT)",
      "KFT/RFT (Kidney/Renal Function Test)",
      "KFT/RFT(Kidney / Renal Function Test)",
    ]
  );

  if (!kftTests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Kidney Function Test (KFT)", "KFT001", "Biochemistry", "Serum", 24, buildNow()]
    );
    kftTests = [{ id: created.id }];
  }

  const parameters = [
    { name: "Urea", unit: "mg/dL", range: "13 - 43" },
    { name: "Creatinine", unit: "mg/dL", range: "0.7 - 1.3" },
    { name: "Uric Acid", unit: "mg/dL", range: "3.5 - 7.2" },
    { name: "Calcium, Total", unit: "mg/dL", range: "8.7 - 10.4" },
    { name: "Phosphorus", unit: "mg/dL", range: "2.4 - 5.1" },
    { name: "Alkaline Phosphatase (ALP)", unit: "U/L", range: "30 - 120" },
    { name: "Total Protein", unit: "g/dL", range: "5.7 - 8.2" },
    { name: "Albumin", unit: "g/dL", range: "3.2 - 4.8" },
    { name: "Sodium", unit: "mEq/L", range: "136 - 145" },
    { name: "Potassium", unit: "mEq/L", range: "3.5 - 5.1" },
    { name: "Chloride", unit: "mEq/L", range: "98 - 107" },
  ];

  for (const kftTest of kftTests) {
    await run("UPDATE tests SET sample_type = ?, active = 1 WHERE id = ?", ["Serum", kftTest.id]);

    for (const [index, definition] of parameters.entries()) {
      let parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [kftTest.id, definition.name]
      );

      if (!parameter && index === 0) {
        parameter = await get(
          `SELECT id FROM test_parameters
           WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           ORDER BY display_order ASC, id ASC LIMIT 1`,
          [kftTest.id, "Result"]
        );
      }

      if (parameter) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ?
           WHERE id = ?`,
          [definition.name, definition.unit, definition.range, index + 1, parameter.id]
        );
        continue;
      }

      await run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
         VALUES (?, ?, ?, ?, ?)`,
        [kftTest.id, definition.name, definition.unit, definition.range, index + 1]
      );
    }
  }
}

async function ensureFactorIiTestConfiguration() {
  let factorIiTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Factor II"]
  );

  if (!factorIiTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Factor II", "PF067", "Hematology", "Plasma", 8, buildNow()]
    );
    factorIiTest = { id: created.id };
  }

  await run(
    "UPDATE tests SET code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
    ["PF067", "Hematology", "Plasma", 8, factorIiTest.id]
  );

  const parameter = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [factorIiTest.id, "FACTOR II, FUNCTIONAL"]
  ) || await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [factorIiTest.id, "Result"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [factorIiTest.id]
  );

  if (parameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["FACTOR II, FUNCTIONAL", "%", "70.00 - 120.00", parameter.id]
    );
    return;
  }

  await run(
    `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
     VALUES (?, ?, ?, ?, 1)`,
    [factorIiTest.id, "FACTOR II, FUNCTIONAL", "%", "70.00 - 120.00"]
  );
}

async function ensureKaryotypeTestConfiguration() {
  let karyotypeTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Karyotype"]
  );

  if (!karyotypeTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Karyotype", "PF068", "Genetics", "Blood", 168, buildNow()]
    );
    karyotypeTest = { id: created.id };
  }

  await run(
    "UPDATE tests SET code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
    ["PF068", "Genetics", "Blood", 168, karyotypeTest.id]
  );

  const fields = [
    ["Karyotype Result / Summary", ""],
    ["ISCN Karyotype", "Use current ISCN nomenclature"],
    ["Specimen / Tissue Source", "State the actual specimen analysed"],
    ["Culture / Harvest Details", "Laboratory record"],
    ["Banding Method / Resolution", "State the validated method and resolution"],
    ["Cells Counted / Analysed / Karyotyped", "State cells evaluated"],
    ["Mosaicism / Clonal Findings, if present", "Report if detected"],
    ["Interpretation", "Laboratory geneticist / cytogeneticist interpretation"],
    ["Limitations", "State assay-specific limitations"],
    ["Recommendations / Correlation", "Clinical or genetic-counselling correlation, if indicated"],
  ];
  const parameters = await all(
    "SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC",
    [karyotypeTest.id]
  );
  const normalize = value => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const genericNames = new Set(["result", "karyotyperesult", "karyotyperesultsummary"]);
  const canUpgrade = parameters.length <= 1
    && parameters.every(parameter => genericNames.has(normalize(parameter.parameter_name))
      && !String(parameter.unit || "").trim()
      && !String(parameter.normal_range || "").trim()
      && !String(parameter.calculation_formula || "").trim()
      && (!parameter.entry_mode || parameter.entry_mode === "manual"));
  const used = await get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [karyotypeTest.id]);
  const linked = await get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [karyotypeTest.id, karyotypeTest.id]);
  if (!canUpgrade || used || linked) return;

  await transaction(async () => {
    for (const [index, [name, normalRange]] of fields.entries()) {
      const parameter = parameters[index];
      if (parameter) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = '', normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = 2, display_order = ?
           WHERE id = ?`,
          [name, normalRange, index + 1, parameter.id]
        );
      } else {
        await run(
          `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order)
           VALUES (?, ?, '', ?, 'manual', NULL, 2, ?)`,
          [karyotypeTest.id, name, normalRange, index + 1]
        );
      }
    }
  });
}

async function ensureKaryotypingChromosomalAnalysisConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["karyotyping (chromosomal analysis)", "karyotyping chromosomal analysis", "chromosomal analysis"],
    schemaName: "Karyotyping (Chromosomal Analysis)",
    sampleType: "Specimen type as specified by the cytogenetics laboratory",
    placeholderNames: ["result", "karyotype result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureKaryotypingWithCBandingConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["karyotyping with c-banding", "karyotyping with c banding", "karyotype c-banding", "c-banding karyotype", "c-banding chromosome analysis"],
    schemaName: "Karyotyping with C-Banding",
    sampleType: "Specimen type as specified by the cytogenetics laboratory",
    placeholderNames: ["result", "karyotype result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

// Run after catalogue restoration. Change only the standard manual output
// fields, leaving lab formulas, units, precision and stored results alone.
async function enableLipidProfileCalculations() {
  const schema = getFallbackReportParameters({ name: "Lipid Profile" });
  const normalize = name => name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const profiles = await all("SELECT id FROM tests WHERE lower(trim(name)) = 'lipid profile'");
  for (const profile of profiles) {
    const rows = await all("SELECT * FROM test_parameters WHERE test_id = ?", [profile.id]);
    const fields = new Map(rows.map(row => [normalize(row.parameter_name), row]));
    if (fields.size !== rows.length) continue;
    const mgdl = row => String(row?.unit || "").toLowerCase().replace(/\s/g, "") === "mg/dl";
    if (!["totalcholesterol", "triglycerides", "hdlcholesterol"].every(key => mgdl(fields.get(key)))) continue;
    for (const field of schema) {
      if (!field.calculationFormula?.startsWith("LIPID_")) continue;
      const row = fields.get(normalize(field.parameterName));
      if (!mgdl(row) || row.entry_mode !== "manual" || row.calculation_formula?.trim()) continue;
      await run("UPDATE test_parameters SET entry_mode = 'calculated', calculation_formula = ? WHERE id = ?",
        [field.calculationFormula, row.id]);
    }
  }
}

async function ensureLipidProfileTestConfiguration() {
  let lipidProfiles = await all(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC",
    ["Lipid Profile"]
  );

  if (!lipidProfiles.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Lipid Profile", "LIPID", "Biochemistry", "Serum", 24, buildNow()]
    );
    lipidProfiles = [{ id: created.id }];
  }

  const parameters = getFallbackReportParameters({ name: "Lipid Profile" }).map(field => ({
    ...field, name: field.parameterName, range: field.normalRange,
  }));

  for (const lipidProfile of lipidProfiles) {
    await run(
      "UPDATE tests SET code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["LIPID", "Biochemistry", "Serum", 24, lipidProfile.id]
    );

    for (const [index, definition] of parameters.entries()) {
      let parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [lipidProfile.id, definition.name]
      );

      if (!parameter && index === 0) {
        parameter = await get(
          `SELECT id FROM test_parameters
           WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           ORDER BY display_order ASC, id ASC LIMIT 1`,
          [lipidProfile.id, "Result"]
        );
      }

      if (parameter) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?, display_order = ?
           WHERE id = ?`,
          [
            definition.name,
            definition.unit,
            definition.range,
            definition.entryMode || "manual",
            definition.calculationFormula || null,
            definition.calculationPrecision ?? 2,
            index + 1,
            parameter.id,
          ]
        );
        continue;
      }

      await run(
        `INSERT INTO test_parameters
         (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          lipidProfile.id,
          definition.name,
          definition.unit,
          definition.range,
          definition.entryMode || "manual",
          definition.calculationFormula || null,
          definition.calculationPrecision ?? 2,
          index + 1,
        ]
      );
    }
  }
}

async function ensureTotalLipidTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Total Lipid", "Total Lipids", "Serum Total Lipids"],
    createName: "Total Lipid",
    createCode: "TOTALLIPID",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Total Lipids, Serum",
    parameterAliases: ["Total Lipid", "Total Lipids", "Result"],
    unit: "mg/dL",
    normalRange: "Laboratory-validated reference interval",
  });
}

async function ensureTotalProteinTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Total Protein", "Total Protein (Serum)", "Serum Total Protein", "Protein, Total"],
    createName: "Total Protein",
    createCode: "TOTALPROTEIN",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Total Protein, Serum",
    parameterAliases: ["Total Protein", "Serum Total Protein", "Protein, Total", "Result"],
    unit: "g/dL",
    normalRange: "Laboratory-validated reference interval",
  });
}

async function ensureLipidComprehensiveProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["lipid comprehensive profile", "comprehensive lipid profile", "advanced lipid profile"],
    schemaName: "Lipid Comprehensive Profile",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureLipoproteinTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["lipoprotein", "lipoprotein test"],
    schemaName: "Lipoprotein",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureLipoproteinProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["lipoprotein profile", "lipoprotein panel"],
    schemaName: "Lipoprotein Profile",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureLithiumTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["lithium", "lithium serum", "lithium level"],
    schemaName: "Lithium",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function findLftTests(db) {
  const normalNames = ["Liver Function Test (LFT)", "LFT (Liver Function Test)"];
  const ggtNames = ["LFT with GGT", "Liver Function Test (LFT) with GGT"];
  const placeholders = [...normalNames, ...ggtNames].map(() => "LOWER(?)").join(", ");
  return db.all(
    `SELECT id, name, code FROM tests
     WHERE LOWER(name) IN (${placeholders})
        OR UPPER(COALESCE(code, '')) IN ('LFT001', 'LFT', 'LFTWITHGGT')
     ORDER BY id ASC`,
    [...normalNames, ...ggtNames],
  );
}

async function configureAstAltRatio(db, testId) {
  const rows = await db.all("SELECT id, parameter_name, unit, calculation_formula FROM test_parameters WHERE test_id = ?", [testId]);
  const find = names => rows.find(row => names.includes(row.parameter_name.toLowerCase().replace(/[^a-z0-9]/g, "")));
  const ast = find(["astsgot", "sgotast", "ast", "sgot"]);
  const alt = find(["altsgpt", "sgptalt", "alt", "sgpt"]);
  const ratio = find(["astaltratio"]);
  if (!ast || !alt || !ratio || ratio.calculation_formula?.trim()) return;
  const unit = row => String(row.unit || "").toLowerCase().replace(/\s/g, "");
  if (unit(ast) !== unit(alt)) return;
  await db.run(
    "UPDATE test_parameters SET entry_mode = 'calculated', calculation_formula = ?, calculation_precision = 2 WHERE id = ?",
    [`{${ast.parameter_name}} / {${alt.parameter_name}}`, ratio.id]
  );
}

async function ensureLftTestConfiguration(db = { all, get, run }) {
  let lftTests = await findLftTests(db);
  let normalLftTests = lftTests.filter((test) => {
    const name = String(test.name || "").toLowerCase();
    const code = String(test.code || "").toUpperCase();
    return !name.includes("with ggt") && code !== "LFTWITHGGT";
  });
  const lftWithGgtTests = lftTests.filter((test) => !normalLftTests.includes(test));

  if (!normalLftTests.length) {
    const created = await db.run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Liver Function Test (LFT)", "LFT001", "Biochemistry", "Serum", 24, buildNow()]
    );
    normalLftTests = [{ id: created.id, name: "Liver Function Test (LFT)", code: "LFT001" }];
    lftTests = [...lftTests, ...normalLftTests];
  }

  const normalParameters = [
    { name: "AST (SGOT)", aliases: ["SGOT / AST"], unit: "U/L", range: "15.00 - 40.00" },
    { name: "ALT (SGPT)", aliases: ["SGPT / ALT"], unit: "U/L", range: "10.00 - 49.00" },
    { name: "AST : ALT Ratio", aliases: ["AST:ALT Ratio", "AST ALT Ratio"], unit: "", range: "< 1.00" },
    { name: "Alkaline Phosphatase (ALP)", aliases: ["ALP (Alkaline Phosphatase)", "Alkaline Phosphatase"], unit: "U/L", range: "30.00 - 120.00" },
    { name: "Bilirubin Total", aliases: ["Total Bilirubin"], unit: "mg/dL", range: "0.30 - 1.20" },
    { name: "Bilirubin Direct", aliases: ["Direct Bilirubin"], unit: "mg/dL", range: "< 0.30" },
    { name: "Bilirubin Indirect", aliases: ["Indirect Bilirubin"], unit: "mg/dL", range: "< 1.10" },
    { name: "Total Protein", aliases: [], unit: "g/dL", range: "5.70 - 8.20" },
    { name: "Albumin", aliases: [], unit: "g/dL", range: "3.20 - 4.80" },
    { name: "Globulin", aliases: [], unit: "g/dL", range: "2.00 - 3.50" },
    { name: "A : G Ratio", aliases: ["A G Ratio", "A:G Ratio"], unit: "", range: "0.90 - 2.00" },
  ];
  const lftWithGgtParameters = [
    ...normalParameters.slice(0, 3),
    { name: "GGTP", aliases: ["GGT", "Gamma Glutamyl Transferase"], unit: "U/L", range: "0.00 - 73.00" },
    ...normalParameters.slice(3),
  ];

  async function configureLft(test, parameters, { removeGgt = false } = {}) {
    await db.run("UPDATE tests SET sample_type = ?, active = 1 WHERE id = ?", ["Serum", test.id]);
    if (removeGgt) {
      await db.run(
        `DELETE FROM test_parameters
         WHERE test_id = ?
           AND LOWER(parameter_name) IN ('ggtp', 'ggt', 'gamma glutamyl transferase', 'gamma-glutamyl transferase (ggt), serum')`,
        [test.id],
      );
    }

    for (const [index, definition] of parameters.entries()) {
      let parameter = null;
      for (const parameterName of [definition.name, ...definition.aliases]) {
        parameter = await db.get(
          `SELECT id FROM test_parameters
           WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           ORDER BY display_order ASC, id ASC LIMIT 1`,
          [test.id, parameterName]
        );
        if (parameter) break;
      }

      if (!parameter && index === 0) {
        parameter = await db.get(
          `SELECT id FROM test_parameters
           WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           ORDER BY display_order ASC, id ASC LIMIT 1`,
          [test.id, "Result"]
        );
      }

      if (parameter) {
        await db.run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ?
           WHERE id = ?`,
          [definition.name, definition.unit, definition.range, index + 1, parameter.id]
        );
        continue;
      }

      await db.run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
         VALUES (?, ?, ?, ?, ?)`,
        [test.id, definition.name, definition.unit, definition.range, index + 1]
      );
    }
    await configureAstAltRatio(db, test.id);
  }

  // The regular LFT deliberately omits GGT/GGTP. It belongs only to the
  // separately ordered "LFT with GGT" panel.
  for (const test of normalLftTests) {
    await configureLft(test, normalParameters, { removeGgt: true });
  }
  for (const test of lftWithGgtTests) {
    await configureLft(test, lftWithGgtParameters);
  }
}

async function ensureAgRatioTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "AGRatio",
      "A G Ratio",
      "A/G Ratio",
      "A : G Ratio",
      "Albumin/Globulin Ratio",
      "Albumin Globulin Ratio",
    ],
    createName: "A/G Ratio",
    createCode: "AGRATIO001",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Total Protein", aliases: [], unit: "g/dL", normalRange: "5.70 - 8.20", entryMode: "manual" },
      { name: "Albumin", aliases: [], unit: "g/dL", normalRange: "3.20 - 4.80", entryMode: "manual" },
      { name: "Globulin", aliases: [], unit: "g/dL", normalRange: "2.00 - 3.50", entryMode: "calculated", formula: "{Total Protein} - {Albumin}", precision: 2 },
      { name: "A : G Ratio", aliases: ["A/G Ratio", "A G Ratio", "A:G Ratio"], unit: "", normalRange: "0.90 - 2.00", entryMode: "calculated", formula: "{Albumin} / {Globulin}", precision: 2 },
    ],
  });
}

async function ensureAnfQualitativeTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "ANF (AntiNuclearFactor) Qualitative",
      "ANF(AntiNudearFactor)Qualitative",
      "ANF (Anti Nuclear Factor) Qualitative",
      "Antinuclear Factor (ANF), Qualitative",
      "ANA / ANF (Anti Nuclear Antibody) - Qualitative",
    ],
    createName: "ANA / ANF (Anti Nuclear Antibody) - Qualitative",
    createCode: "ANFQUAL001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "ANF (Anti Nuclear Factor), Qualitative",
        aliases: ["ANA / ANF", "Antinuclear Antibody", "ANA, Qualitative"],
        unit: "",
        normalRange: "Negative",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureProstaticAcidPhosphataseTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "AcidPhosphataseProstate/PAP",
      "Acid Phosphatase Prostate / PAP",
      "Acid Phosphatase, Prostatic",
      "Prostatic Acid Phosphatase",
      "Prostatic Acid Phosphatase (PAP)",
    ],
    createName: "Prostatic Acid Phosphatase (PAP)",
    createCode: "PAP001",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Prostatic Acid Phosphatase (PAP), Serum",
        aliases: ["Prostatic Acid Phosphatase", "Acid Phosphatase Prostate", "PAP"],
        unit: "ng/mL",
        normalRange: "0.00 - 3.50",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureTotalAcidPhosphataseTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "AcidPhosphataseTotal",
      "Acid Phosphatase Total",
      "Acid Phosphatase, Total",
      "Acid Phosphatase, Total, Serum",
      "Total Acid Phosphatase",
    ],
    createName: "Acid Phosphatase, Total",
    createCode: "ACPT001",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Acid Phosphatase, Total, Serum",
        aliases: ["Acid Phosphatase, Total", "Acid Phosphatase Total", "Total Acid Phosphatase"],
        unit: "U/L",
        normalRange: "0.00 - 4.30",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureAldehydeTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Aldehyde Test (AT)",
      "Aldehyde Test",
      "Napier's Aldehyde Test",
      "Napier Aldehyde Test",
      "Formol-Gel Test",
      "Formol Gel Test",
    ],
    createName: "Aldehyde Test (AT)",
    createCode: "ALDEHYDEAT001",
    category: "Microbiology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Aldehyde Test Result",
        aliases: ["Napier's Aldehyde Test Result", "Formol-Gel Result"],
        unit: "",
        normalRange: "Negative / No jellification",
        entryMode: "manual",
      },
      {
        name: "Reaction Time",
        aliases: ["Jellification Time", "Gelation Time"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Reaction Grade",
        aliases: ["Grade", "Reaction Intensity"],
        unit: "",
        normalRange: "+ / ++ / +++ / ++++",
        entryMode: "manual",
      },
      {
        name: "Comments",
        aliases: ["Comment", "Remarks"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureAldosteroneTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Aldosterone", "Aldosterone, Serum", "Serum Aldosterone"],
    createName: "Aldosterone",
    createCode: "ALDOSTERONE001",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Aldosterone, Serum",
        aliases: ["Serum Aldosterone", "Aldosterone"],
        unit: "ng/dL",
        normalRange: "≤ 21.0 (≥ 11 years, a.m.)",
        entryMode: "manual",
      },
      {
        name: "Collection Posture",
        aliases: ["Posture", "Patient Position"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Collection Time",
        aliases: ["Time of Collection"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Comments",
        aliases: ["Comment", "Remarks"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureBloodAllergyTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Allergy (Blood)",
      "Allergy Blood",
      "Blood Allergy",
      "Allergen-Specific IgE Panel",
    ],
    createName: "Allergy (Blood)",
    createCode: "ALLERGYBLOOD001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Allergen-Specific IgE Result / Findings",
        aliases: ["Allergen-Specific IgE Result", "Specific IgE Result", "Result / Findings"],
        unit: "kUA/L",
        normalRange: "Class 0 / < 0.10 per allergen",
        entryMode: "manual",
      },
      {
        name: "Allergen / Panel Tested",
        aliases: ["Allergen Tested", "Panel Tested", "Allergen"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Reported Class",
        aliases: ["IgE Class", "Class"],
        unit: "",
        normalRange: "Class 0 - 6",
        entryMode: "manual",
      },
      {
        name: "Comments",
        aliases: ["Comment", "Remarks", "Clinical Interpretation"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureDrugAllergyTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Allergy (Drug)",
      "Allergy Drug",
      "Drug Allergy",
      "Drug-Specific IgE",
    ],
    createName: "Allergy (Drug)",
    createCode: "ALLERGYDRUG001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 72,
    parameters: [
      {
        name: "Drug-Specific IgE Result / Findings",
        aliases: ["Drug-Specific IgE Result", "Specific IgE Result", "Result / Findings"],
        unit: "kUA/L",
        normalRange: "Class 0 / < 0.10",
        entryMode: "manual",
      },
      {
        name: "Drug / Determinant Tested",
        aliases: ["Drug Tested", "Drug", "Drug Allergen"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Reported Class",
        aliases: ["IgE Class", "Class"],
        unit: "",
        normalRange: "Class 0 - 6",
        entryMode: "manual",
      },
      {
        name: "Reaction History / Clinical Details",
        aliases: ["Reaction History", "Clinical Details"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Comments",
        aliases: ["Comment", "Remarks", "Clinical Interpretation"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureRandomUrineAlphaAmylaseTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Alpha Amylase (Urine)",
      "Alpha Amylase, Urine",
      "Alpha Amylase (Random Urine)",
      "Amylase, Random Urine",
      "Random Urine Amylase",
    ],
    createName: "Alpha Amylase (Urine)",
    createCode: "UALPHAAMY001",
    category: "Biochemistry",
    sampleType: "Random Urine",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Alpha Amylase, Random Urine",
        aliases: ["Alpha Amylase, Urine", "Urine Amylase", "Amylase, Random Urine"],
        unit: "U/L",
        normalRange: "Male: 16 - 491; Female: 21 - 447",
        entryMode: "manual",
      },
      {
        name: "Comments",
        aliases: ["Comment", "Remarks"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureTimedUrineAmylaseTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Amylase (24 hrs. urine)",
      "Amylase (24 hrs urine)",
      "Amylase (24-hour Urine)",
      "Amylase, 24-Hour Urine",
      "24-Hour Urine Amylase",
    ],
    createName: "Amylase (24 hrs. urine)",
    createCode: "UAMY24H001",
    category: "Biochemistry",
    sampleType: "24-Hour Urine",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Amylase Excretion, 24-Hour Urine",
        aliases: ["Amylase Excretion, Timed Urine", "Amylase, 24-Hour Urine", "Urine Amylase Excretion"],
        unit: "U/hour",
        normalRange: "Male: 0 - 18; Female: 0 - 17",
        entryMode: "manual",
      },
      {
        name: "Amylase Concentration, Urine",
        aliases: ["Urine Amylase Concentration", "Amylase, Urine, Per Volume"],
        unit: "U/L",
        normalRange: "Not established",
        entryMode: "manual",
      },
      {
        name: "Total Urine Volume",
        aliases: ["Urine Volume", "Total Volume"],
        unit: "mL",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Collection Duration",
        aliases: ["Collection Time", "Timing Interval"],
        unit: "hours",
        normalRange: "24",
        entryMode: "manual",
      },
      {
        name: "Comments",
        aliases: ["Comment", "Remarks"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureAmmoniaTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Ammonia", "Ammonia, Plasma", "Plasma Ammonia", "NH3 (Ammonia), Plasma"],
    createName: "Ammonia",
    createCode: "AMMONIA001",
    category: "Biochemistry",
    sampleType: "EDTA Plasma",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Ammonia, Plasma",
        aliases: ["Plasma Ammonia", "Ammonia", "NH3"],
        unit: "µmol/L",
        normalRange: "≤ 30",
        entryMode: "manual",
      },
      {
        name: "Specimen Handling / Processing Note",
        aliases: ["Specimen Handling", "Processing Note", "Specimen Condition"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Comments",
        aliases: ["Comment", "Remarks"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureAndrogenPanelTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Androgens (Testosterone &DHEAS)",
      "Androgens (Testosterone & DHEA-S)",
      "Androgens (Testosterone & DHEAS)",
      "Testosterone & DHEA-S",
      "Testosterone and DHEA-S Panel",
    ],
    createName: "Androgens (Testosterone & DHEA-S)",
    createCode: "ANDROGENPANEL001",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Testosterone, Total, Serum",
        aliases: ["Testosterone, Total", "Total Testosterone", "Testosterone"],
        unit: "ng/dL",
        normalRange: "Male >=19 y: 240 - 950; Female >=19 y: 8 - 60",
        entryMode: "manual",
      },
      {
        name: "DHEA-S, Serum",
        aliases: ["DHEAS, Serum", "DHEA-S", "DHEAS", "Dehydroepiandrosterone Sulfate", "Dehydroepiandrosterone Sulphate"],
        unit: "\u00b5g/dL",
        normalRange: "Age- and sex-specific (see report table)",
        entryMode: "manual",
      },
      {
        name: "Collection Time",
        aliases: ["Time of Collection"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Comments",
        aliases: ["Comment", "Remarks"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureAndrostenedioneTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Androsteindione(A4)",
      "Androsteindione (A4)",
      "Androstenedione(A4)",
      "Androstenedione (A4)",
      "Androstenedione",
      "4-Androstenedione",
      "Delta-4-Androstenedione",
    ],
    createName: "Androstenedione (A4)",
    createCode: "ANDROSTENEDIONE001",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Androstenedione (A4), Serum",
        aliases: ["Androstenedione, Serum", "Androstenedione (A4)", "Androsteindione (A4)", "4-Androstenedione", "Delta-4-Androstenedione", "A4"],
        unit: "ng/dL",
        normalRange: "Adult male: 40 - 150; Adult female: 30 - 200",
        entryMode: "manual",
      },
      {
        name: "Collection Time",
        aliases: ["Time of Collection"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Comments",
        aliases: ["Comment", "Remarks"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
    ],
  });
}

async function ensureComprehensiveAnemiaProfileTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "AnemiaComprehenssiveProfilefd",
      "Anemia Comprehensive Profile",
      "Anaemia Comprehensive Profile",
      "Comprehensive Anemia Profile",
      "Comprehensive Anaemia Profile",
    ],
    createName: "Anemia Comprehensive Profile",
    createCode: "ANEMIACOMPREHENSIVE001",
    category: "Hematology",
    sampleType: "EDTA Whole Blood and Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Haemoglobin (Hb)", aliases: ["Hemoglobin (Hb)", "Haemoglobin", "Hemoglobin", "Hb"], unit: "g/dL", normalRange: "Male: 13.5 - 17.5; Female: 12.0 - 15.5", entryMode: "manual" },
      { name: "Red Blood Cell (RBC) Count", aliases: ["Total RBC Count", "RBC Count", "RBC"], unit: "mill/cumm", normalRange: "Male: 4.5 - 5.9; Female: 4.1 - 5.1", entryMode: "manual" },
      { name: "Hematocrit (HCT / PCV)", aliases: ["Haematocrit", "Hematocrit", "HCT", "PCV"], unit: "%", normalRange: "Male: 41 - 53; Female: 36 - 46", entryMode: "manual" },
      { name: "Mean Corpuscular Volume (MCV)", aliases: ["MCV"], unit: "fL", normalRange: "80 - 100", entryMode: "manual" },
      { name: "Mean Corpuscular Haemoglobin (MCH)", aliases: ["Mean Corpuscular Hemoglobin (MCH)", "MCH"], unit: "pg", normalRange: "27 - 32", entryMode: "manual" },
      { name: "Mean Corpuscular Haemoglobin Concentration (MCHC)", aliases: ["Mean Corpuscular Hemoglobin Concentration (MCHC)", "MCHC"], unit: "g/dL", normalRange: "32 - 36", entryMode: "manual" },
      { name: "Red Cell Distribution Width (RDW-CV)", aliases: ["RDW-CV", "RDW"], unit: "%", normalRange: "11.5 - 14.5", entryMode: "manual" },
      { name: "Total Leucocyte Count (TLC)", aliases: ["Total Leukocyte Count (TLC)", "TLC", "WBC Count"], unit: "cells/cumm", normalRange: "4,000 - 11,000", entryMode: "manual" },
      { name: "Platelet Count", aliases: ["Platelets"], unit: "cells/cumm", normalRange: "150,000 - 450,000", entryMode: "manual" },
      { name: "Reticulocyte Count", aliases: ["Reticulocytes"], unit: "%", normalRange: "0.5 - 2.5", entryMode: "manual" },
      { name: "Peripheral Smear / RBC Morphology", aliases: ["Peripheral Smear", "RBC Morphology", "Result / Findings", "Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Serum Iron", aliases: ["Iron, Serum", "Iron"], unit: "mcg/dL", normalRange: "Male: 50 - 150; Female: 35 - 145", entryMode: "manual" },
      { name: "Total Iron Binding Capacity (TIBC)", aliases: ["TIBC", "Total Iron Binding Capacity"], unit: "mcg/dL", normalRange: "250 - 400", entryMode: "manual" },
      { name: "Transferrin Saturation", aliases: ["Percent Saturation", "Iron Saturation"], unit: "%", normalRange: "14 - 50", entryMode: "calculated", formula: "{Serum Iron} / {Total Iron Binding Capacity (TIBC)} * 100", precision: 1 },
      { name: "Ferritin, Serum", aliases: ["Serum Ferritin", "Ferritin"], unit: "ng/mL", normalRange: "22 - 322", entryMode: "manual" },
      { name: "Vitamin B12, Serum", aliases: ["Serum Vitamin B12", "Vitamin B12", "Cobalamin"], unit: "pg/mL", normalRange: "200 - 900", entryMode: "manual" },
      { name: "Folate, Serum", aliases: ["Serum Folate", "Folate", "Folic Acid"], unit: "ng/mL", normalRange: "> 5.38", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAnemiaScreeningProfileTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["AnemiaScreeningProfile", "Anemia Screening Profile", "Anaemia Screening Profile", "Anemia Screen", "Anaemia Screen"],
    createName: "Anemia Screening Profile",
    createCode: "ANEMIASCREENING001",
    category: "Hematology",
    sampleType: "EDTA Whole Blood and Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Haemoglobin (Hb)", aliases: ["Hemoglobin (Hb)", "Haemoglobin", "Hemoglobin", "Hb"], unit: "g/dL", normalRange: "Male: 13.5 - 17.5; Female: 12.0 - 15.5", entryMode: "manual" },
      { name: "Red Blood Cell (RBC) Count", aliases: ["Total RBC Count", "RBC Count", "RBC"], unit: "mill/cumm", normalRange: "Male: 4.5 - 5.9; Female: 4.1 - 5.1", entryMode: "manual" },
      { name: "Hematocrit (HCT / PCV)", aliases: ["Haematocrit", "Hematocrit", "HCT", "PCV"], unit: "%", normalRange: "Male: 41 - 53; Female: 36 - 46", entryMode: "manual" },
      { name: "Mean Corpuscular Volume (MCV)", aliases: ["MCV"], unit: "fL", normalRange: "80 - 100", entryMode: "manual" },
      { name: "Mean Corpuscular Haemoglobin (MCH)", aliases: ["Mean Corpuscular Hemoglobin (MCH)", "MCH"], unit: "pg", normalRange: "27 - 32", entryMode: "manual" },
      { name: "Mean Corpuscular Haemoglobin Concentration (MCHC)", aliases: ["Mean Corpuscular Hemoglobin Concentration (MCHC)", "MCHC"], unit: "g/dL", normalRange: "32 - 36", entryMode: "manual" },
      { name: "Red Cell Distribution Width (RDW-CV)", aliases: ["RDW-CV", "RDW"], unit: "%", normalRange: "11.5 - 14.5", entryMode: "manual" },
      { name: "Total Leucocyte Count (TLC)", aliases: ["Total Leukocyte Count (TLC)", "TLC", "WBC Count"], unit: "cells/cumm", normalRange: "4,000 - 11,000", entryMode: "manual" },
      { name: "Platelet Count", aliases: ["Platelets"], unit: "cells/cumm", normalRange: "150,000 - 450,000", entryMode: "manual" },
      { name: "Serum Iron", aliases: ["Iron, Serum", "Iron"], unit: "mcg/dL", normalRange: "Male: 50 - 150; Female: 35 - 145", entryMode: "manual" },
      { name: "Total Iron Binding Capacity (TIBC)", aliases: ["TIBC", "Total Iron Binding Capacity"], unit: "mcg/dL", normalRange: "250 - 400", entryMode: "manual" },
      { name: "Transferrin Saturation", aliases: ["Percent Saturation", "Iron Saturation"], unit: "%", normalRange: "14 - 50", entryMode: "calculated", formula: "{Serum Iron} / {Total Iron Binding Capacity (TIBC)} * 100", precision: 1 },
      { name: "Ferritin, Serum", aliases: ["Serum Ferritin", "Ferritin"], unit: "ng/mL", normalRange: "22 - 322", entryMode: "manual" },
      { name: "Screening Findings", aliases: ["Result / Findings", "Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAntenatalProfileTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["AntenatalProfile", "Antenatal Profile", "Antenatal Booking Profile", "Antenatal Screening Profile"],
    createName: "Antenatal Profile",
    createCode: "ANTENATALPROFILE001",
    category: "Clinical Pathology",
    sampleType: "EDTA Whole Blood, Serum / Plasma and Urine",
    turnaroundHours: 24,
    parameters: [
      { name: "Gestational Age / Trimester", aliases: ["Gestational Age", "Trimester", "Period of Gestation", "POG"], unit: "", normalRange: "Clinical information", entryMode: "manual" },
      { name: "Haemoglobin (Hb)", aliases: ["Hemoglobin (Hb)", "Haemoglobin", "Hemoglobin", "Hb"], unit: "g/dL", normalRange: "Pregnancy / trimester-specific laboratory interval", entryMode: "manual" },
      { name: "Total Leucocyte Count (TLC)", aliases: ["Total Leukocyte Count (TLC)", "TLC", "WBC Count"], unit: "cells/cumm", normalRange: "Pregnancy / trimester-specific laboratory interval", entryMode: "manual" },
      { name: "Platelet Count", aliases: ["Platelets"], unit: "cells/cumm", normalRange: "Pregnancy-specific laboratory interval", entryMode: "manual" },
      { name: "ABO Blood Group", aliases: ["Blood Group", "ABO Group"], unit: "", normalRange: "Not applicable", entryMode: "manual" },
      { name: "Rh(D) Type", aliases: ["Rh Type", "Rh Factor", "Rhesus (D)", "Rhesus Factor"], unit: "", normalRange: "Not applicable", entryMode: "manual" },
      { name: "Red-cell Antibody Screen (ICT)", aliases: ["Antibody Screen", "Indirect Coombs Test", "Indirect Coombs", "ICT"], unit: "", normalRange: "Negative", entryMode: "manual" },
      { name: "Glucose / GDM Screening", aliases: ["GDM Screening", "Glucose Challenge Test", "75 g OGTT", "Oral Glucose Tolerance Test", "Blood Glucose", "Glucose"], unit: "mg/dL", normalRange: "Test-, gestation- and protocol-specific", entryMode: "manual" },
      { name: "HIV 1 & 2 Screen", aliases: ["HIV 1 and 2 Screen", "HIV Screen", "HIV 1/2"], unit: "", normalRange: "Non-reactive", entryMode: "manual" },
      { name: "Hepatitis B Surface Antigen (HBsAg)", aliases: ["HBsAg", "Hepatitis B Screen"], unit: "", normalRange: "Non-reactive", entryMode: "manual" },
      { name: "Hepatitis C Screen (Anti-HCV)", aliases: ["Anti-HCV", "HCV Antibody", "Hepatitis C Screen"], unit: "", normalRange: "Non-reactive", entryMode: "manual" },
      { name: "Syphilis Screen (VDRL / RPR)", aliases: ["VDRL", "RPR", "Syphilis Screen"], unit: "", normalRange: "Non-reactive", entryMode: "manual" },
      { name: "Urine Protein / Albumin", aliases: ["Urine Albumin", "Urine Protein", "Albumin, Urine"], unit: "", normalRange: "Negative", entryMode: "manual" },
      { name: "Urine Glucose", aliases: ["Glucose, Urine", "Urine Sugar"], unit: "", normalRange: "Negative", entryMode: "manual" },
      { name: "Urine Culture / Bacteriuria Screen", aliases: ["Urine Culture", "Bacteriuria Screen", "Urine Culture Result"], unit: "", normalRange: "No significant growth", entryMode: "manual" },
      { name: "Overall Findings", aliases: ["Result / Findings", "Screening Findings", "Interpretation", "Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAntiTpoTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Anti TPO (Anti ThyroidPeroxidase)",
      "Anti TPO (Anti Thyroid Peroxidase)",
      "Anti-TPO Antibody",
      "Anti Thyroid Peroxidase Antibody",
      "Thyroid Peroxidase Antibody",
      "Thyroperoxidase Antibodies",
    ],
    createName: "Anti TPO (Anti Thyroid Peroxidase)",
    createCode: "ANTITPO001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Anti-TPO Antibody, Serum",
        aliases: ["Anti TPO, Serum", "Anti Thyroid Peroxidase Antibody", "Anti TPO (Anti Thyroid Peroxidase)", "Thyroperoxidase Antibodies, Serum", "TPOAb"],
        unit: "U/mL",
        normalRange: "< 60.00",
        entryMode: "manual",
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAntiTgTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Anti Tg (Anti Thyroglobulin)",
      "Anti-Tg Antibody",
      "Anti Thyroglobulin Antibody",
      "Thyroglobulin Antibody",
      "Thyroglobulin Antibodies",
    ],
    createName: "Anti Tg (Anti Thyroglobulin)",
    createCode: "ANTITG001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Anti-Tg Antibody, Serum",
        aliases: ["Anti - Tg, Serum", "Anti Tg, Serum", "Anti Thyroglobulin Antibody", "Anti Tg (Anti Thyroglobulin)", "Thyroglobulin Antibody, Serum", "TgAb"],
        unit: "U/mL",
        normalRange: "< 60.00",
        entryMode: "manual",
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAntiInsulinAntibodyTestConfiguration(db = { all, get, run }) {
  const supportedNames = new Set([
    "antiinsulinantibody", "insulinantibody", "insulinantibodies", "insulinautoantibodyiaa",
  ]);
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%insulin%antibod%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!supportedNames.has(normalizedName) || String(test.report_body || "").trim()) continue;

    if (!String(test.sample_type || "").trim()) {
      await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
    }

    const parameters = await db.all(
      "SELECT id, parameter_name, unit, normal_range FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC",
      [test.id]
    );
    if (!parameters.length) {
      await db.run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
         VALUES (?, ?, '', ?, 'manual', 1)`,
        [test.id, "Insulin Antibodies (IAA), Serum", "Assay-specific negative cut-off"]
      );
      continue;
    }

    const parameter = parameters[0];
    if (parameters.length !== 1 || String(parameter.parameter_name || "").trim().toLowerCase() !== "result"
      || String(parameter.unit || "").trim() || String(parameter.normal_range || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (!used) {
      await db.run(
        "UPDATE test_parameters SET parameter_name = ?, normal_range = ? WHERE id = ?",
        ["Insulin Antibodies (IAA), Serum", "Assay-specific negative cut-off", parameter.id]
      );
    }
  }
}

async function ensureAntiLeptospiraAntibodyTestConfiguration(db = { all, get, run }) {
  const supportedNames = new Set(["antileptospiraantibody", "leptospiraantibody"]);
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%leptospira%antibod%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!supportedNames.has(normalizedName) || String(test.report_body || "").trim()) continue;

    if (!String(test.sample_type || "").trim()) {
      await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
    }

    const parameters = await db.all(
      "SELECT id, parameter_name, unit, normal_range FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC",
      [test.id]
    );
    if (!parameters.length) {
      await db.run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
         VALUES (?, ?, '', ?, 'manual', 1)`,
        [test.id, "Anti-Leptospira Antibody, Serum", "Negative / non-reactive (assay-specific)"]
      );
      continue;
    }

    const parameter = parameters[0];
    if (parameters.length !== 1 || String(parameter.parameter_name || "").trim().toLowerCase() !== "result"
      || String(parameter.unit || "").trim() || String(parameter.normal_range || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (!used) {
      await db.run(
        "UPDATE test_parameters SET parameter_name = ?, normal_range = ? WHERE id = ?",
        ["Anti-Leptospira Antibody, Serum", "Negative / non-reactive (assay-specific)", parameter.id]
      );
    }
  }
}

async function ensureAntiMicrosomalAntibodyTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%microsomal%antibod%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalizedName !== "antimicrosomalantibody" || String(test.report_body || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 5) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 2) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureAntiDsDnaAntibodyTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%dna%antibod%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalizedName !== "antidsdnaantibody" || String(test.report_body || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 4) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureAntiSsDnaAntibodyTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%ss%dna%antibod%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalizedName !== "antissdnaantibody" || String(test.report_body || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 4) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureAntiHistoneAntibodyTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%histone%antibod%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalizedName !== "antihistoneantibody" || String(test.report_body || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 4) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureAntiRibosomalPAntibodyTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%ribosom%p%antibod%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalizedName !== "antiribosomalpantibody" || String(test.report_body || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 4) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureAntiCcpAbTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%ccp%ab%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalizedName !== "anticcpab" || String(test.report_body || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 4) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureAntiSpermAntibodyTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, report_body FROM tests WHERE LOWER(name) LIKE '%sperm%antibod%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalizedName !== "antispermantibody" || String(test.report_body || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 6) continue;

    await db.transaction(async () => {
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 3) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureApolipoproteinA1TestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%apolipoprotein%a1%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalizedName !== "apolipoproteina1" || String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^serum\b/i.test(test.sample_type)) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 4) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureUrineArsenicTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%arsenic%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!["arsenicurine", "urinearsenic"].includes(normalizedName) || String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^urine\b/i.test(test.sample_type)) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 5) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Urine", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureArthritisProfileTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%arthritis%profile%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalizedName !== "arthritisprofile" || String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^serum\b/i.test(test.sample_type)) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundle = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundle) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 8) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureAsciticFluidGramStainTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%ascitic%gram%stain%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!["asciticfluidsgramstain", "asciticfluidgramstain"].includes(normalizedName)
      || String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim()
      && !/^ascitic\s*fluid\b/i.test(test.sample_type)) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundle = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundle) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const isBlankManual = field => !String(field.unit || "").trim()
      && !String(field.normal_range || "").trim()
      && !String(field.calculation_formula || "").trim()
      && (!field.entry_mode || field.entry_mode === "manual");
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && isBlankManual(parameters[0]);
    const legacyMicroscopy = parameters.length === 3
      && parameters.map(field => String(field.parameter_name || "").trim().toLowerCase()).join("|") === "findings|impression|comments"
      && parameters.every(isBlankManual);
    if (parameters.length && !placeholder && !legacyMicroscopy) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 7) continue;
    const reused = legacyMicroscopy
      ? new Map([[3, parameters[0].id], [5, parameters[1].id], [6, parameters[2].id]])
      : placeholder ? new Map([[0, parameters[0].id]]) : new Map();

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Ascitic Fluid", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (reused.has(index)) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.unit, field.normalRange, index + 1, reused.get(index)]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureAsciticFluidTotalProteinTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%ascitic%protein%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!["asciticfluidforprotein", "asciticfluidtotalprotein"].includes(normalizedName)
      || String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim()
      && !/^ascitic\s*fluid\b/i.test(test.sample_type)) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundle = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundle) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 5) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Ascitic Fluid", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureBactecAerobicCultureTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, report_body FROM tests WHERE LOWER(name) LIKE '%bactec%aerobic%bacteria%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (normalizedName !== "bacteccultureforaerobicbacteria"
      || String(test.report_body || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundle = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundle) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const isBlankManual = field => !String(field.unit || "").trim()
      && !String(field.normal_range || "").trim()
      && !String(field.calculation_formula || "").trim()
      && (!field.entry_mode || field.entry_mode === "manual");
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && isBlankManual(parameters[0]);
    const legacyCulture = parameters.length === 4
      && parameters.map(field => String(field.parameter_name || "").trim().toLowerCase()).join("|")
        === "culture result|organism isolated|antibiotic sensitivity|comments"
      && parameters.every(isBlankManual);
    const legacyImportedCulture = parameters.length === 4
      && parameters.map(field => String(field.parameter_name || "").trim().toLowerCase()).join("|")
        === "afb culture result|organism isolated|drug sensitivity|comments"
      && parameters.every(isBlankManual);
    if (parameters.length && !placeholder && !legacyCulture && !legacyImportedCulture) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 11) continue;
    const reused = legacyCulture
      ? new Map([[3, parameters[0].id], [7, parameters[1].id], [9, parameters[2].id], [10, parameters[3].id]])
      : placeholder ? new Map([[3, parameters[0].id]]) : new Map();

    await db.transaction(async () => {
      for (const [index, field] of fields.entries()) {
        if (reused.has(index)) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.unit, field.normalRange, index + 1, reused.get(index)]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureBactecAnaerobicCultureTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, report_body FROM tests WHERE LOWER(name) LIKE '%bactec%anaerobic%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!["bacteccultureforanaerobicbacteria", "bactecanaerobicculture"].includes(normalizedName)
      || String(test.report_body || "").trim()) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundle = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundle) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const isBlankManual = field => !String(field.unit || "").trim()
      && !String(field.normal_range || "").trim()
      && !String(field.calculation_formula || "").trim()
      && (!field.entry_mode || field.entry_mode === "manual");
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && isBlankManual(parameters[0]);
    const legacyCulture = parameters.length === 4
      && parameters.map(field => String(field.parameter_name || "").trim().toLowerCase()).join("|")
        === "culture result|organism isolated|antibiotic sensitivity|comments"
      && parameters.every(isBlankManual);
    const legacyImportedCulture = parameters.length === 4
      && parameters.map(field => String(field.parameter_name || "").trim().toLowerCase()).join("|")
        === "afb culture result|organism isolated|drug sensitivity|comments"
      && parameters.every(isBlankManual);
    if (parameters.length && !placeholder && !legacyCulture && !legacyImportedCulture) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 11) continue;
    const reused = legacyCulture
      ? new Map([[3, parameters[0].id], [7, parameters[1].id], [9, parameters[2].id], [10, parameters[3].id]])
      : placeholder ? new Map([[3, parameters[0].id]]) : new Map();

    await db.transaction(async () => {
      for (const [index, field] of fields.entries()) {
        if (reused.has(index)) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.unit, field.normalRange, index + 1, reused.get(index)]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureBronchialPapCytologyTestConfigurations(db = { all, get, run, transaction }) {
  const specimens = new Map([
    ["bronchialbrushingforpap", "Bronchial Brushing"],
    ["bronchiallavageforpap", "Bronchial Lavage"],
    ["bronchialwashingforpap", "Bronchial Washing"],
  ]);
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) LIKE '%bronchial%'"
  );

  for (const test of tests) {
    const normalizedName = String(test.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const specimen = specimens.get(normalizedName);
    if (!specimen || String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim()
      && String(test.sample_type).toLowerCase().replace(/[^a-z0-9]/g, "") !== specimen.toLowerCase().replace(/[^a-z0-9]/g, "")) continue;

    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundled) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 11) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", [specimen, test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 8) {
          await db.run(
            `UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?`,
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureAnticardiolipinIggTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "AntiCardiolipinAntibodyIgG",
      "Anti Cardiolipin Antibody IgG",
      "Anticardiolipin Antibody IgG",
      "Anticardiolipin IgG",
      "Cardiolipin Antibody IgG",
      "Phospholipid (Cardiolipin) Antibodies, IgG",
    ],
    createName: "Anti Cardiolipin Antibody IgG",
    createCode: "ACLIGG001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Anticardiolipin Antibody IgG, Serum",
        aliases: ["Anti Cardiolipin Antibody IgG", "AntiCardiolipinAntibodyIgG", "Cardiolipin Antibody IgG", "Phospholipid (Cardiolipin) Antibodies, IgG", "aCL IgG"],
        unit: "GPL-U/mL",
        normalRange: "< 15.0",
        entryMode: "manual",
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAnticardiolipinIgaTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Anti Cardiolipin Antibody IgA",
      "AntiCardiolipinAntibodyIgA",
      "Anticardiolipin Antibody IgA",
      "Anticardiolipin IgA",
      "Cardiolipin Antibody IgA",
      "Phospholipid (Cardiolipin) Antibodies, IgA",
    ],
    createName: "Anti Cardiolipin Antibody IgA",
    createCode: "ACLIGA001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Anticardiolipin Antibody IgA, Serum",
        aliases: ["Anti Cardiolipin Antibody IgA", "AntiCardiolipinAntibodyIgA", "Cardiolipin Antibody IgA", "Phospholipid (Cardiolipin) Antibodies, IgA", "aCL IgA"],
        unit: "APL-U/mL",
        normalRange: "< 15.0",
        entryMode: "manual",
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAnticardiolipinIgaIgmPanelTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Anti Cardiolipin Antibody IgA & IgM",
      "Anti Cardiolipin Antibody IgA &IgM",
      "AntiCardiolipinAntibodyIgA&IgM",
      "Anticardiolipin Antibody IgA & IgM",
      "Anticardiolipin IgA & IgM",
      "Cardiolipin Antibody IgA & IgM",
      "Phospholipid (Cardiolipin) Antibodies, IgA & IgM",
    ],
    createName: "Anti Cardiolipin Antibody IgA & IgM",
    createCode: "ACLIGAIGM001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Anticardiolipin Antibody IgA, Serum",
        aliases: ["Anti Cardiolipin Antibody IgA", "Cardiolipin Antibody IgA", "aCL IgA", "IgA Result", "Result IgA"],
        unit: "APL-U/mL",
        normalRange: "< 15.0",
        entryMode: "manual",
      },
      {
        name: "Anticardiolipin Antibody IgM, Serum",
        aliases: ["Anti Cardiolipin Antibody IgM", "Cardiolipin Antibody IgM", "aCL IgM", "IgM Result", "Result IgM"],
        unit: "MPL-U/mL",
        normalRange: "< 15.0",
        entryMode: "manual",
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAnticardiolipinIgaIggPanelTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Anti Cardiolipin Antibody IgA & IgG",
      "Anti Cardiolipin Antibody IgA &IgG",
      "AntiCardiolipinAntibodyIgA&IgG",
      "Anticardiolipin Antibody IgA & IgG",
      "Anticardiolipin IgA & IgG",
      "Cardiolipin Antibody IgA & IgG",
      "Phospholipid (Cardiolipin) Antibodies, IgA & IgG",
    ],
    createName: "Anti Cardiolipin Antibody IgA & IgG",
    createCode: "ACLIGAIGG001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Anticardiolipin Antibody IgA, Serum",
        aliases: ["Anti Cardiolipin Antibody IgA", "Cardiolipin Antibody IgA", "aCL IgA", "IgA Result", "Result IgA"],
        unit: "APL-U/mL",
        normalRange: "< 15.0",
        entryMode: "manual",
      },
      {
        name: "Anticardiolipin Antibody IgG, Serum",
        aliases: ["Anti Cardiolipin Antibody IgG", "Cardiolipin Antibody IgG", "aCL IgG", "IgG Result", "Result IgG"],
        unit: "GPL-U/mL",
        normalRange: "< 15.0",
        entryMode: "manual",
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAnticardiolipinIggIgmPanelTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Anti Cardiolipin Antibody IgG & IgM",
      "Anti Cardiolipin Antibody IgG &IgM",
      "AntiCardiolipinAntibodyIgG&IgM",
      "Anticardiolipin Antibody IgG & IgM",
      "Anticardiolipin IgG & IgM",
      "Cardiolipin Antibody IgG & IgM",
      "Phospholipid (Cardiolipin) Antibodies, IgG & IgM",
    ],
    createName: "Anti Cardiolipin Antibody IgG & IgM",
    createCode: "ACLIGGIGM001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Anticardiolipin Antibody IgG, Serum",
        aliases: ["Anti Cardiolipin Antibody IgG", "Cardiolipin Antibody IgG", "aCL IgG", "IgG Result", "Result IgG"],
        unit: "GPL-U/mL",
        normalRange: "< 15.0",
        entryMode: "manual",
      },
      {
        name: "Anticardiolipin Antibody IgM, Serum",
        aliases: ["Anti Cardiolipin Antibody IgM", "Cardiolipin Antibody IgM", "aCL IgM", "IgM Result", "Result IgM"],
        unit: "MPL-U/mL",
        normalRange: "< 15.0",
        entryMode: "manual",
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAnticardiolipinIgmTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "AntiCardiolipinAntibodyIgM",
      "Anti Cardiolipin Antibody IgM",
      "Anticardiolipin Antibody IgM",
      "Anticardiolipin IgM",
      "Cardiolipin Antibody IgM",
      "Phospholipid (Cardiolipin) Antibodies, IgM",
    ],
    createName: "Anti Cardiolipin Antibody IgM",
    createCode: "ACLIGM001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Anticardiolipin Antibody IgM, Serum",
        aliases: ["Anti Cardiolipin Antibody IgM", "AntiCardiolipinAntibodyIgM", "Cardiolipin Antibody IgM", "Phospholipid (Cardiolipin) Antibodies, IgM", "aCL IgM"],
        unit: "MPL-U/mL",
        normalRange: "< 15.0",
        entryMode: "manual",
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureApolipoproteinBTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Apolipoprotein B",
      "Apolipoprotein B-100",
      "ApolipoproteinB",
      "Apo B",
      "ApoB",
      "ApoB-100",
    ],
    createName: "Apolipoprotein B",
    createCode: "APOLB001",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Apolipoprotein B, Serum",
        aliases: ["Apolipoprotein B", "Apolipoprotein B-100", "Apo B", "ApoB", "ApoB-100"],
        unit: "mg/dL",
        normalRange: "< 90",
        entryMode: "manual",
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAsciticFluidAnalysisTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Ascitic Fluid (Cell Count,Biochemistry..)",
      "Ascitic Fluid (Cell Count, Biochemistry)",
      "Ascitic Fluid Analysis (Cell Count & Biochemistry)",
      "Peritoneal Fluid (Cell Count, Biochemistry)",
    ],
    createName: "Ascitic Fluid Analysis (Cell Count & Biochemistry)",
    createCode: "ASCFULL001",
    category: "Biochemistry",
    sampleType: "Ascitic Fluid",
    turnaroundHours: 24,
    parameters: [
      { name: "Specimen / Site", aliases: ["Specimen", "Site"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Appearance", aliases: ["Physical Appearance"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Colour", aliases: ["Color"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Total Nucleated Cell Count", aliases: ["Total Cell Count", "Total WBC Count", "WBC Count"], unit: "cells/\u00b5L", normalRange: "", entryMode: "manual" },
      { name: "Red Blood Cell Count", aliases: ["RBC Count"], unit: "cells/\u00b5L", normalRange: "", entryMode: "manual" },
      { name: "Neutrophils", aliases: ["Polymorphs", "PMN Percent", "PMN %"], unit: "%", normalRange: "", entryMode: "manual" },
      { name: "Lymphocytes", aliases: ["Lymphocyte Percent", "Lymphocyte %"], unit: "%", normalRange: "", entryMode: "manual" },
      { name: "Monocytes / Macrophages", aliases: ["Monocytes", "Macrophages"], unit: "%", normalRange: "", entryMode: "manual" },
      { name: "Other Cells / Mesothelial Cells", aliases: ["Other Cells", "Mesothelial Cells"], unit: "%", normalRange: "", entryMode: "manual" },
      {
        name: "Absolute PMN Count",
        aliases: ["Absolute Neutrophil Count", "PMN Count"],
        unit: "cells/\u00b5L",
        normalRange: "< 250 (clinical decision limit)",
        entryMode: "calculated",
        formula: "{Total Nucleated Cell Count} * {Neutrophils} / 100",
        precision: 0,
      },
      { name: "Ascitic Fluid Albumin", aliases: ["Fluid Albumin", "Albumin, Ascitic Fluid"], unit: "g/dL", normalRange: "", entryMode: "manual" },
      { name: "Serum Albumin, Paired", aliases: ["Paired Serum Albumin", "Serum Albumin"], unit: "g/dL", normalRange: "", entryMode: "manual" },
      {
        name: "Serum-Ascites Albumin Gradient (SAAG)",
        aliases: ["Serum Ascites Albumin Gradient", "SAAG"],
        unit: "g/dL",
        normalRange: "",
        entryMode: "calculated",
        formula: "{Serum Albumin, Paired} - {Ascitic Fluid Albumin}",
        precision: 2,
      },
      { name: "Ascitic Fluid Total Protein", aliases: ["Fluid Total Protein", "Total Protein, Ascitic Fluid", "Protein"], unit: "g/dL", normalRange: "", entryMode: "manual" },
      { name: "Ascitic Fluid Glucose", aliases: ["Fluid Glucose", "Glucose"], unit: "mg/dL", normalRange: "", entryMode: "manual" },
      { name: "Ascitic Fluid LDH", aliases: ["Fluid LDH", "LDH"], unit: "U/L", normalRange: "", entryMode: "manual" },
      { name: "Ascitic Fluid Amylase", aliases: ["Fluid Amylase", "Amylase"], unit: "U/L", normalRange: "", entryMode: "manual" },
      { name: "Impression", aliases: ["Interpretation"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureSerumBicarbonateTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Bicarbonate (Hco3)",
      "Bicarbonate (HCO3)",
      "Bicarbonate, Serum",
      "Serum Bicarbonate",
      "Total CO2, Serum",
    ],
    createName: "Bicarbonate (HCO3)",
    createCode: "BICARB001",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Bicarbonate (HCO3), Serum",
        aliases: ["Bicarbonate, Serum", "Bicarbonate (HCO3)", "Bicarbonate", "Total CO2, Serum", "Serum Total CO2", "HCO3"],
        unit: "mmol/L",
        normalRange: "22 - 29",
        entryMode: "manual",
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureBilirubinFractionationTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Bilirubin Total, Direct & Indirect",
      "Bilirubin Total Direct Indirect",
      "Total, Direct & Indirect Bilirubin",
      "Bilirubin Fractionation",
    ],
    createName: "Bilirubin Total, Direct & Indirect",
    createCode: "BILIFRAC001",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Bilirubin Total, Serum",
        aliases: ["Bilirubin Total", "Total Bilirubin", "Total Bilirubin, Serum"],
        unit: "mg/dL",
        normalRange: "0.30 - 1.20",
        entryMode: "manual",
      },
      {
        name: "Bilirubin Direct, Serum",
        aliases: ["Bilirubin Direct", "Direct Bilirubin", "Direct Bilirubin, Serum"],
        unit: "mg/dL",
        normalRange: "< 0.30",
        entryMode: "manual",
      },
      {
        name: "Bilirubin Indirect, Serum",
        aliases: ["Bilirubin Indirect", "Indirect Bilirubin", "Indirect Bilirubin, Serum"],
        unit: "mg/dL",
        normalRange: "< 1.10",
        entryMode: "calculated",
        formula: "{Bilirubin Total, Serum} - {Bilirubin Direct, Serum}",
        precision: 2,
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureMediumSectionBiopsyTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Biopsy (Medium section)",
      "Biopsy (Medium Section)",
      "Biopsy Medium Section",
      "Medium Section Biopsy",
    ],
    createName: "Biopsy (Medium Section)",
    createCode: "BIOPSYMED001",
    category: "Histopathology",
    sampleType: "Tissue",
    turnaroundHours: 24,
    parameters: [
      { name: "Clinical History", aliases: ["Clinical Data"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Specimen / Site", aliases: ["Specimen", "Site"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Procedure", aliases: ["Biopsy Procedure", "Type of Biopsy"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Fixative", aliases: ["Specimen Received In", "Received In"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Gross Description", aliases: ["Gross"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Blocks Submitted", aliases: ["Sections Submitted", "Cassettes / Blocks"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Microscopic Description", aliases: ["Microscopy", "Microscopic Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Final Diagnosis", aliases: ["Diagnosis", "Histopathological Diagnosis"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Margins (If Applicable)", aliases: ["Margins", "Margin Status"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Special Stains / IHC", aliases: ["Ancillary Studies", "Special Stains", "Immunohistochemistry"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comment", aliases: ["Comments", "Note", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureSmallSectionBiopsyTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Biopsy(SmallSection)",
      "Biopsy (Small Section)",
      "Biopsy Small Section",
      "Small Section Biopsy",
    ],
    createName: "Biopsy (Small Section)",
    createCode: "BIOPSYSMALL001",
    category: "Histopathology",
    sampleType: "Tissue",
    turnaroundHours: 24,
    parameters: [
      { name: "Clinical History", aliases: ["Clinical Data"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Specimen / Site", aliases: ["Specimen", "Site"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Procedure", aliases: ["Biopsy Procedure", "Type of Biopsy"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Fixative", aliases: ["Specimen Received In", "Received In"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Gross Description", aliases: ["Gross"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Blocks Submitted", aliases: ["Sections Submitted", "Cassettes / Blocks"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Microscopic Description", aliases: ["Microscopy", "Microscopic Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Final Diagnosis", aliases: ["Diagnosis", "Histopathological Diagnosis"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Adequacy / Limitations", aliases: ["Specimen Adequacy", "Limitations", "Adequacy"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Margins (If Applicable)", aliases: ["Margins", "Margin Status"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Special Stains / IHC", aliases: ["Ancillary Studies", "Special Stains", "Immunohistochemistry"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comment", aliases: ["Comments", "Note", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureBloodCultureSensitivityTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "BloodCulture&Sensitivity",
      "Blood Culture & Sensitivity",
      "Blood Culture and Sensitivity",
    ],
    createName: "Blood Culture & Sensitivity",
    createCode: "BLOODCULTURESENS001",
    category: "Microbiology",
    sampleType: "Blood",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Culture Status / Result",
        aliases: ["Blood Culture Result", "Culture Result", "AFB Culture Result", "Result"],
        unit: "",
        normalRange: "No growth",
        entryMode: "manual",
      },
      { name: "Specimen / Collection Site", aliases: ["Specimen", "Collection Site"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Collection Date / Time", aliases: ["Collection Date and Time", "Collection Time"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Bottle / Set", aliases: ["Culture Bottle / Set", "Bottle Type", "Set Number"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Culture System / Method", aliases: ["Culture Method", "Method"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Report Status", aliases: ["Culture Report Status"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Gram Stain", aliases: ["Gram Stain from Positive Bottle", "Preliminary Gram Stain"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Time to Positivity", aliases: ["TTP"], unit: "hours", normalRange: "", entryMode: "manual" },
      { name: "Organism Isolated", aliases: ["Organism", "Isolate"], unit: "", normalRange: "No growth", entryMode: "manual" },
      { name: "Identification Method", aliases: ["Organism Identification Method"], unit: "", normalRange: "", entryMode: "manual" },
      {
        name: "Antimicrobial Susceptibility",
        aliases: ["Antibiotic Sensitivity", "Drug Sensitivity", "Drug Susceptibility", "Sensitivity", "Susceptibility"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      { name: "Resistance Markers / Alerts", aliases: ["Resistance Markers", "Resistance Alert", "Alerts"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Final Comments", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureBodyFluidCultureSensitivityTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "BodyFluid Culture &Sensitivity",
      "Body Fluid Culture & Sensitivity",
      "Body Fluid Culture and Sensitivity",
      "Sterile Body Fluid Culture & Sensitivity",
    ],
    createName: "Body Fluid Culture & Sensitivity",
    createCode: "BODYFLUIDCULTURESENS001",
    category: "Microbiology",
    sampleType: "Body Fluid",
    turnaroundHours: 24,
    parameters: [
      { name: "Culture Status / Result", aliases: ["Body Fluid Culture Result", "Culture Result", "AFB Culture Result", "Result"], unit: "", normalRange: "No growth", entryMode: "manual" },
      { name: "Fluid Type / Source", aliases: ["Fluid Type", "Specimen / Site", "Specimen", "Source"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Anatomic Site / Collection Procedure", aliases: ["Anatomic Site", "Collection Site", "Collection Procedure"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Collection Date / Time", aliases: ["Collection Date and Time", "Collection Time"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Report Status", aliases: ["Culture Report Status"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Direct Gram Stain", aliases: ["Gram Stain", "Direct Smear"], unit: "", normalRange: "No organisms seen", entryMode: "manual" },
      { name: "Aerobic Culture", aliases: ["Aerobic Culture Result"], unit: "", normalRange: "No growth", entryMode: "manual" },
      { name: "Anaerobic Culture", aliases: ["Anaerobic Culture Result"], unit: "", normalRange: "No growth", entryMode: "manual" },
      { name: "Organism(s) Isolated", aliases: ["Organism Isolated", "Organism", "Isolate"], unit: "", normalRange: "No growth", entryMode: "manual" },
      { name: "Identification Method", aliases: ["Organism Identification Method"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Antimicrobial Susceptibility", aliases: ["Antibiotic Sensitivity", "Drug Sensitivity", "Drug Susceptibility", "Sensitivity", "Susceptibility"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Resistance Markers / Alerts", aliases: ["Resistance Markers", "Resistance Alert", "Alerts"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Final Comments", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureBodyFluidTotalProteinTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Body Fluides for Proein",
      "Body Fluids for Protein",
      "Body Fluid for Protein",
      "Total Protein, Body Fluid",
    ],
    createName: "Total Protein, Body Fluid",
    createCode: "BODYFLUIDPROTEIN001",
    category: "Biochemistry",
    sampleType: "Body Fluid",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Total Protein, Body Fluid",
        aliases: ["Protein, Total, Body Fluid", "Body Fluid Total Protein", "Body Fluid Protein", "Result"],
        unit: "g/dL",
        normalRange: "Interpretive / fluid-specific",
        entryMode: "manual",
      },
      { name: "Fluid Type / Source", aliases: ["Fluid Type", "Specimen / Site", "Specimen", "Source"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Collection Date / Time", aliases: ["Collection Date and Time", "Collection Time"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Appearance", aliases: ["Fluid Appearance"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Paired Serum Total Protein", aliases: ["Serum Total Protein", "Total Protein, Serum"], unit: "g/dL", normalRange: "", entryMode: "manual" },
      {
        name: "Fluid / Serum Protein Ratio",
        aliases: ["Fluid-to-Serum Protein Ratio", "Protein Ratio"],
        unit: "",
        normalRange: "Pleural fluid: > 0.50 supports exudate (one Light criterion)",
        entryMode: "calculated",
        formula: "{Total Protein, Body Fluid} / {Paired Serum Total Protein}",
        precision: 2,
      },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureJointFluidProteinTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["joint fluid for protein", "joint fluid protein", "protein joint fluid", "synovial fluid protein"],
    schemaName: "Joint Fluid for Protein",
    sampleType: "Joint (Synovial) Fluid",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureBodyFluidChlorideTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Body Fluids for Chloride",
      "Body Fluid for Chloride",
      "Chloride, Body Fluid",
      "Body Fluid Chloride",
    ],
    createName: "Chloride, Body Fluid",
    createCode: "BODYFLUIDCHLORIDE001",
    category: "Biochemistry",
    sampleType: "Body Fluid",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Chloride, Body Fluid",
        aliases: ["Body Fluid Chloride", "Chloride Fluid", "Chloride", "Result"],
        unit: "mmol/L",
        normalRange: "Interpretive / fluid-specific",
        entryMode: "manual",
      },
      { name: "Fluid Type / Source", aliases: ["Fluid Type", "Specimen / Site", "Specimen", "Source"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Collection Date / Time", aliases: ["Collection Date and Time", "Collection Time"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Appearance", aliases: ["Fluid Appearance"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Method / Analyzer", aliases: ["Method", "Analyzer"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Remarks", "Clinical Interpretation"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureJointFluidChlorideTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["joint fluid for chloride", "joint fluid chloride", "chloride joint fluid", "synovial fluid chloride"],
    schemaName: "Joint Fluid for Chloride",
    sampleType: "Joint (Synovial) Fluid",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureCsfFluidChlorideTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('csffluidfor chloride', 'csf fluid for chloride', 'csf fluid chloride', 'chloride, csf', 'csf chloride', 'cerebrospinal fluid chloride')"
  );
  const fields = getFallbackReportParameters({ name: "CSF Fluid for Chloride" });

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^(csf|cerebrospinal|spinal fluid)/i.test(test.sample_type)) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Cerebrospinal Fluid (CSF)", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureCsfFluidProteinTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('csffluidforprotein', 'csf fluid for protein', 'csf fluid protein', 'protein, csf', 'csf protein', 'cerebrospinal fluid protein')"
  );
  const fields = getFallbackReportParameters({ name: "CSF Fluid for Protein" });

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^(csf|cerebrospinal|spinal fluid)/i.test(test.sample_type)) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Cerebrospinal Fluid (CSF)", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureCsfFluidSpecificGravityTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('csffluidforspecificgravity', 'csf fluid for specific gravity', 'csf fluid specific gravity', 'specific gravity, csf', 'csf specific gravity', 'cerebrospinal fluid specific gravity')"
  );
  const fields = getFallbackReportParameters({ name: "CSF Fluid for Specific Gravity" });
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^(csf|cerebrospinal|spinal fluid)/i.test(test.sample_type)) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`, [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim() && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Cerebrospinal Fluid (CSF)", test.id]);
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?", [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]);
        } else {
          await db.run(`INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
            VALUES (?, ?, ?, ?, 'manual', ?)`, [test.id, field.parameterName, field.unit, field.normalRange, index + 1]);
        }
      }
    });
  }
}

async function ensureCsfFluidGlucoseTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('csffluidforsugar', 'csf fluid for sugar', 'csf fluid glucose', 'glucose, csf', 'csf glucose', 'cerebrospinal fluid glucose')");
  const fields = getFallbackReportParameters({ name: "CSF Fluid for Sugar" });
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^(csf|cerebrospinal|spinal fluid)/i.test(test.sample_type)) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all(`SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`, [test.id]);
    const placeholder = parameters.length === 1 && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim() && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim() && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Cerebrospinal Fluid (CSF)", test.id]);
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?, display_order = ? WHERE id = ?", [field.parameterName, field.unit, field.normalRange, field.entryMode, field.calculationFormula, field.calculationPrecision, index + 1, parameters[0].id]);
        else await db.run(`INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [test.id, field.parameterName, field.unit, field.normalRange, field.entryMode, field.calculationFormula, field.calculationPrecision, index + 1]);
      }
    });
  }
}

async function ensureBlankReportFormatConfiguration(db, { names, schemaName, sampleType, sampleTypePattern, placeholderNames = ["result"] }) {
  const quotedNames = names.map(name => `'${String(name).replace(/'/g, "''")}'`).join(", ");
  const tests = await db.all(`SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN (${quotedNames})`);
  const fields = getFallbackReportParameters({ name: schemaName });
  const normalize = value => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const allowedPlaceholderNames = new Set(placeholderNames.map(normalize));
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && sampleTypePattern && !sampleTypePattern.test(test.sample_type)) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all(`SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`, [test.id]);
    const placeholder = parameters.length > 0
      && parameters.length <= allowedPlaceholderNames.size
      && parameters.every(parameter => allowedPlaceholderNames.has(normalize(parameter.parameter_name))
        && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim()
        && !String(parameter.calculation_formula || "").trim()
        && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim() && sampleType) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", [sampleType, test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) {
          await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?, display_order = ? WHERE id = ?", [field.parameterName, field.unit, field.normalRange, field.entryMode, field.calculationFormula, field.calculationPrecision, index + 1, existing.id]);
        } else {
          await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [test.id, field.parameterName, field.unit, field.normalRange, field.entryMode, field.calculationFormula, field.calculationPrecision, index + 1]);
        }
      }
    });
  }
}

async function ensureHbElectrophoresisTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hb electrophoresis", "hemoglobin electrophoresis", "haemoglobin electrophoresis", "hemoglobinopathy assessment", "haemoglobinopathy assessment"],
    schemaName: "Hb Electrophoresis",
    sampleType: "Whole Blood",
    sampleTypePattern: /^(whole blood|blood|edta)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureJointFluidSugarTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["joint fluid for sugar", "joint fluid glucose", "glucose joint fluid", "synovial fluid glucose"],
    schemaName: "Joint Fluid for Sugar",
    sampleType: "Joint (Synovial) Fluid",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureKahnTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["kahn test", "kahn"],
    schemaName: "Kahn Test",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureKalaAzarRapidTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["kalazar (rapid test)", "kala azar (rapid test)", "kalazar rapid test", "kala azar rapid test", "kalazar", "kala azar", "rk39 rapid test"],
    schemaName: "Kalazar (Rapid Test)",
    sampleType: "Use specimen type validated by the rapid-test kit",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureLeishmaniaKalaAzarAntibodyIggTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["leishmania / kala-azar antibody igg", "leishmania kala-azar antibody igg", "leishmania antibody igg", "kala-azar antibody igg", "kala azar antibody igg"],
    schemaName: "Leishmania / Kala-Azar Antibody IgG",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureLeishmaniaKalaAzarAntibodyIgmTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["leishmania / kala-azar antibody igm", "leishmania kala-azar antibody igm", "leishmania antibody igm", "kala-azar antibody igm", "kala azar antibody igm"],
    schemaName: "Leishmania / Kala-Azar Antibody IgM",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureLeptospiraAntibodiesIggIgmTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["leptospira antibodies (igg & igm)", "leptospira antibodies igg & igm", "leptospira igg igm", "leptospira igg & igm"],
    schemaName: "Leptospira Antibodies (IgG & IgM)",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureLeptospiraAntibodyIggTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["leptospira antibody igg", "leptospira igg", "anti-leptospira igg", "anti leptospira igg"],
    schemaName: "Leptospira Antibody IgG",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureLeptospiraAntibodyIgmTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["leptospira antibody igm", "leptospira igm", "anti-leptospira igm", "anti leptospira igm"],
    schemaName: "Leptospira Antibody IgM",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureUrineCalcium24HourTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["calcium(24 hrs urine)", "calcium (24 hrs urine)", "calcium, 24 hour urine", "calcium, urine, 24 hour", "24 hour urine calcium", "urine calcium, 24 hour"],
    schemaName: "Calcium(24 hrs Urine)", sampleType: "24-Hour Urine", sampleTypePattern: /^(24\s*(hour|hr)|timed)\s*urine|^urine\b/i,
  });
}

async function ensureCapillaryFragilityTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["capillary fragility test", "capillary fragility", "tourniquet test"],
    schemaName: "Capillary Fragility Test", sampleType: "Clinical bedside / skin examination",
  });
}

async function ensureCardiacProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cardiac profile", "cardiac marker profile"], schemaName: "Cardiac Profile", sampleType: "Serum / Plasma", sampleTypePattern: /^(serum|plasma|whole blood)/i,
  });
}

async function ensureColorectalCancerMonitorProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["colorectal cancer monitor profile", "colorectal cancer monitor", "colon cancer monitor profile"],
    schemaName: "Colorectal Cancer Monitor Profile",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureLiverBiopsyTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["liver biopsy", "histopathology liver biopsy"],
    schemaName: "Liver Biopsy",
    sampleType: "Tissue",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureLiverCancerMonitorProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["liver cancer monitor profile", "liver cancer monitor", "hepatocellular carcinoma monitor profile"],
    schemaName: "Liver Cancer Monitor Profile",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureLupusAnticoagulantTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["lupus anticoagulant", "lupus anticoagulant profile", "la evaluation"],
    schemaName: "Lupus Anticoagulant",
    sampleType: "Citrated Plasma",
    sampleTypePattern: /^(citrated plasma|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureMdmaScreenTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["mdma screen", "mdma urine screen", "ecstasy screen"],
    schemaName: "MDMA Screen",
    sampleType: "Urine",
    sampleTypePattern: /^(urine|random urine)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureUrineMagnesiumTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["magnesium (urine)", "urine magnesium", "magnesium urine", "magnesium 24 hour urine"],
    schemaName: "Magnesium (Urine)",
    sampleType: "Urine",
    sampleTypePattern: /^(urine|random urine|24.hour urine)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureMalariaPanPfAntigenTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["malaria (pan / pf ) antigen", "malaria pan pf antigen", "malaria pf pan antigen", "malaria antigen pan pf"],
    schemaName: "Malaria (Pan / Pf ) Antigen",
    sampleType: "Whole Blood",
    sampleTypePattern: /^(whole blood|blood|edta blood)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureMalariaProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["malaria profile", "malaria panel", "malaria workup profile"],
    schemaName: "Malaria Profile",
    sampleType: "Whole Blood",
    sampleTypePattern: /^(whole blood|blood|edta blood)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureMaleInfertilityProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["male infertility profile", "male infertility panel", "infertility profile male"],
    schemaName: "Male Infertility Profile",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureManganeseTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["manganese", "manganese serum", "manganese whole blood"],
    schemaName: "Manganese",
    sampleType: "Whole Blood",
    sampleTypePattern: /^(whole blood|blood|serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureMeaslesRubeolaIggTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["measles / rubeola antibody igg", "measles rubeola antibody igg", "measles rubeola igg", "measles igg", "rubeola igg"],
    schemaName: "Measles / Rubeola Antibody IgG",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureMeaslesRubeolaIgmTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["measles / rubeola antibody igm", "measles rubeola antibody igm", "measles rubeola igm", "measles igm", "rubeola igm"],
    schemaName: "Measles / Rubeola Antibody IgM",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureMenstrualBloodTbPcrTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["menstrual blood for tb pcr", "menstrual blood tb pcr", "endometrial menstrual blood tb pcr"],
    schemaName: "Menstrual Blood for TB PCR",
    sampleType: "Menstrual Blood",
    sampleTypePattern: /^(menstrual blood|endometrial|blood)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureMicrofilariaTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["micro filaria", "microfilaria", "microfilariae", "microfilarial smear"],
    schemaName: "Micro Filaria",
    sampleType: "Peripheral Blood",
    sampleTypePattern: /^(peripheral blood|whole blood|blood|edta blood)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureMicroalbuminUrineTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["microalbumin (urine)", "microalbumin urine", "urine microalbumin", "microalbuminuria"],
    schemaName: "Microalbumin (Urine)",
    sampleType: "Spot Urine",
    sampleTypePattern: /^(spot urine|urine|random urine|first morning urine)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureNasalSwabGramStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["nasal swab gram stain", "nasal swabgram stain", "nasal gram stain", "gram stain nasal swab"],
    schemaName: "Nasal Swab Gram Stain",
    sampleType: "Nasal Swab",
    sampleTypePattern: /^(nasal|nose|anterior nares|nasopharyngeal)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureOncologyProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["oncology profile", "oncology marker profile", "tumor marker profile", "tumour marker profile"],
    schemaName: "Oncology Profile",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureOptimalItAntigenTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["optimal it antigen", "optimal-it antigen", "optimal it malaria antigen", "optimal it"],
    schemaName: "Optimal IT Antigen",
    sampleType: "Whole Blood",
    sampleTypePattern: /^(whole blood|blood|edta blood)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureOsmoticFragilityTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["osmotic fragility test", "osmotic fragility", "erythrocyte osmotic fragility", "rbc osmotic fragility"],
    schemaName: "Osmotic fragility Test",
    sampleType: "EDTA Whole Blood",
    sampleTypePattern: /^(edta whole blood|whole blood|blood|edta blood)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureOvarianFunctionProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["ovarian function profile", "ovarian function panel", "ovarian reserve profile"],
    schemaName: "Ovarian Function Profile",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureAdditionalProfileReportConfigurations(db = { all, get, run, transaction }) {
  const configurations = [
    {
      names: ["oxygen for each day(after 1st 3 days)", "oxygen for each day (after 1st 3 days)", "oxygen each day after first 3 days"],
      schemaName: "Oxygen for each Day(after 1st 3 Days)",
      sampleType: "Oxygen Therapy Service",
      sampleTypePattern: /^(oxygen therapy service|oxygen therapy|oxygen)$/i,
    },
    {
      names: ["oxygen( 3 days)", "oxygen (3 days)", "oxygen 3 days"],
      schemaName: "Oxygen( 3 Days)",
      sampleType: "Oxygen Therapy Service",
      sampleTypePattern: /^(oxygen therapy service|oxygen therapy|oxygen)$/i,
    },
    {
      names: ["p anca (anti - pr3)", "p-anca (anti-pr3)", "p anca anti pr3"],
      schemaName: "P ANCA (Anti - PR3)",
      sampleType: "Serum",
      sampleTypePattern: /^(serum|plasma)$/i,
    },
    {
      names: ["pra (plasma renin activity)", "plasma renin activity", "pra"],
      schemaName: "PRA (Plasma Renin Activity)",
      sampleType: "EDTA Plasma",
      sampleTypePattern: /^(edta plasma|plasma)$/i,
    },
    {
      names: ["psa (prostate specific antigen)", "prostate specific antigen", "psa"],
      schemaName: "PSA (Prostate Specific Antigen)",
      sampleType: "Serum",
      sampleTypePattern: /^(serum|plasma)$/i,
    },
    {
      names: ["pth (para thyroid hormone)", "parathyroid hormone", "pth"],
      schemaName: "PTH (Para Thyroid Hormone)",
      sampleType: "Serum",
      sampleTypePattern: /^(serum|plasma)$/i,
    },
    {
      names: ["pth - (intact molecule)", "pth (intact molecule)", "intact parathyroid hormone", "intact pth"],
      schemaName: "PTH - (Intact Molecule)",
      sampleType: "Serum",
      sampleTypePattern: /^(serum|plasma)$/i,
    },
    {
      names: ["puo - work up profile", "puo work up profile", "puo workup profile", "fever of unknown origin workup"],
      schemaName: "PUO - Work Up Profile",
      sampleType: "Multiple Specimens / As Applicable",
      sampleTypePattern: /^(multiple specimens|as applicable|serum|blood)$/i,
    },
    {
      names: ["pus afb stain", "pus acid fast bacilli stain", "afb stain pus"],
      schemaName: "PUS AFB Stain",
      sampleType: "Pus / Aspirate",
      sampleTypePattern: /^(pus|aspirate|wound aspirate|abscess aspirate)/i,
    },
  ];

  for (const configuration of configurations) {
    await ensureBlankReportFormatConfiguration(db, {
      ...configuration,
      placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
    });
  }
}

async function ensurePusAfbStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pus afb stain", "pus acid fast bacilli stain", "afb stain pus"],
    schemaName: "PUS AFB Stain",
    sampleType: "Pus / Aspirate",
    sampleTypePattern: /^(pus|aspirate|wound aspirate|abscess aspirate)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePusCultureSensitivityTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pus culture & sensitivity", "pus culture and sensitivity", "pus c/s", "pus culture"],
    schemaName: "PUS Culture & Sensitivity",
    sampleType: "Pus / Aspirate",
    sampleTypePattern: /^(pus|aspirate|wound aspirate|abscess aspirate)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks", "afb culture result", "culture result", "drug sensitivity", "antibiotic sensitivity", "organism isolated"],
  });
}

async function ensureAnySiteSwabCultureSensitivityConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["swab culture & sensitivity for any site swab", "any site swab culture & sensitivity", "swab culture & sensitivity"],
    schemaName: "Swab Culture & Sensitivity for Any Site Swab",
    sampleType: "Site Swab",
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks", "afb culture result", "culture result", "drug sensitivity", "antibiotic sensitivity", "antimicrobial susceptibility", "organism isolated"],
  });
}

async function ensurePusGramStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pus gram stain", "pus gram staining", "gram stain pus"],
    schemaName: "PUS Gram Stain",
    sampleType: "Pus / Aspirate",
    sampleTypePattern: /^(pus|aspirate|wound aspirate|abscess aspirate)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks", "advice", "clinical details"],
  });
}

async function ensurePeritonealFluidChlorideTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["peritoneal fluid chloride", "ascitic fluid chloride", "chloride peritoneal fluid"],
    schemaName: "Peritoneal Fluid Chloride",
    sampleType: "Peritoneal (Ascitic) Fluid",
    sampleTypePattern: /^(peritoneal|ascitic|abdominal fluid)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePeritonealFluidGramStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["peritoneal fluid gram stain", "ascitic fluid gram stain", "gram stain peritoneal fluid"],
    schemaName: "Peritoneal Fluid Gram Stain",
    sampleType: "Peritoneal (Ascitic) Fluid",
    sampleTypePattern: /^(peritoneal|ascitic|abdominal fluid)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePeritonealFluidLdhTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["peritoneal fluid ldh", "ascitic fluid ldh", "ldh peritoneal fluid"],
    schemaName: "Peritoneal Fluid LDH",
    sampleType: "Peritoneal (Ascitic) Fluid",
    sampleTypePattern: /^(peritoneal|ascitic|abdominal fluid)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePeritonealFluidProteinTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["peritoneal fluid protein", "ascitic fluid protein", "protein peritoneal fluid"],
    schemaName: "Peritoneal Fluid Protein",
    sampleType: "Peritoneal (Ascitic) Fluid",
    sampleTypePattern: /^(peritoneal|ascitic|abdominal fluid)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePeritonealFluidSugarTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["peritoneal fluid sugar", "peritoneal fluid glucose", "ascitic fluid sugar", "ascitic fluid glucose", "glucose peritoneal fluid"],
    schemaName: "Peritoneal Fluid Sugar",
    sampleType: "Peritoneal (Ascitic) Fluid",
    sampleTypePattern: /^(peritoneal|ascitic|abdominal fluid)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePeritonealFluidSpecificGravityTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["peritoneal fluid for specific gravity", "peritoneal fluid specific gravity", "ascitic fluid specific gravity", "specific gravity peritoneal fluid"],
    schemaName: "Peritoneal Fluid for Specific Gravity",
    sampleType: "Peritoneal (Ascitic) Fluid",
    sampleTypePattern: /^(peritoneal|ascitic|abdominal fluid)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePertussisTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pertussis", "bordetella pertussis", "whooping cough"],
    schemaName: "Pertussis",
    sampleType: "Nasopharyngeal Swab",
    sampleTypePattern: /^(nasopharyngeal|np swab|nasal|respiratory)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePhenytoinTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["phenytoin / dilantin", "phenytoin", "dilantin"],
    schemaName: "Phenytoin / Dilantin",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePhospholipidTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["phospholipid"],
    schemaName: "Phospholipid",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePhospholipidAntibodyIgGTestConfiguration(db = { all, get, run, transaction }) {
  await ensureBlankReportFormatConfiguration(db, {
    names: ["phospholipid antibody igg (apla - g)", "phospholipid antibody igg"],
    schemaName: "Phospholipid Antibody IgG (APLA - G)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });

  // Correct the initial blank-format seed only. It has never been used for a
  // patient, has no bundle link, and its first field identifies this exact
  // pre-release configuration; custom catalogue work is left untouched.
  const test = await db.get("SELECT id, report_body FROM tests WHERE LOWER(name) = ?", ["phospholipid antibody igg (apla - g)"]);
  if (!test || String(test.report_body || "").trim()) return;
  if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) return;
  if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) return;
  const parameters = await db.all("SELECT id, parameter_name FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
  if (parameters.length !== 8 || String(parameters[0]?.parameter_name || "").trim() !== "Phospholipid (Cardiolipin) Antibody, IgG") return;
  const fields = getFallbackReportParameters({ name: "Phospholipid Antibody IgG (APLA - G)" });
  await db.transaction(async () => {
    for (const [index, field] of fields.entries()) {
      await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?, display_order = ? WHERE id = ?", [field.parameterName, field.unit, field.normalRange, field.entryMode, field.calculationFormula, field.calculationPrecision, index + 1, parameters[index].id]);
    }
  });
}

async function ensurePhospholipidAntibodyIgMTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["phospholipid antibody igm (apla - m)", "phospholipid antibody igm"],
    schemaName: "Phospholipid Antibody IgM (APLA - M)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureUrinePhosphorus24HourTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["phosphorus (24 hrs. urine)", "phosphorus (24 hour urine)", "phosphorus 24 hour urine", "phosphate 24 hour urine"],
    schemaName: "Phosphorus (24 hrs. urine)",
    sampleType: "24-Hour Urine",
    sampleTypePattern: /^(24|urine)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureOxygenContentTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["plasma 02contents (p02)", "plasma o2 contents (po2)", "oxygen content", "blood oxygen content"],
    schemaName: "Plasma 02contents (P02)",
    sampleType: "Heparinized Whole Blood",
    sampleTypePattern: /^(arterial|venous|mixed venous|whole blood|heparinized)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePleuralFluidSpecificGravityTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pleural fluid specific gravity", "specific gravity pleural fluid"],
    schemaName: "Pleural Fluid Specific Gravity",
    sampleType: "Pleural Fluid",
    sampleTypePattern: /^(pleural|thoracic|chest fluid)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePleuralFluidProteinTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pleural fluid for protein", "pleural fluid protein", "protein pleural fluid"],
    schemaName: "Pleural Fluid for Protein",
    sampleType: "Pleural Fluid",
    sampleTypePattern: /^(pleural|thoracic|chest fluid)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePleuralFluidSugarTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pleural fluid for sugar", "pleural fluid sugar", "pleural fluid glucose", "glucose pleural fluid"],
    schemaName: "Pleural Fluid for Sugar",
    sampleType: "Pleural Fluid",
    sampleTypePattern: /^(pleural|thoracic|chest fluid)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePostCoitalTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["post coital test", "postcoital test", "post coital", "pct"],
    schemaName: "Post Coital Test",
    sampleType: "Cervical Mucus",
    sampleTypePattern: /^(cervical|vaginal|genital tract mucus)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureUrinePotassium24HourTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["potassium(24 hour urine)", "potassium (24 hour urine)", "potassium 24 hour urine", "potassium 24 hr urine"],
    schemaName: "Potassium(24 hour Urine)",
    sampleType: "24-Hour Urine",
    sampleTypePattern: /^(24|urine)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureRandomUrinePotassiumTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["potassium(randam)", "potassium(random)", "random urine potassium", "potassium random urine"],
    schemaName: "Potassium(Randam)",
    sampleType: "Random Urine",
    sampleTypePattern: /^(random|spot|urine)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePreEmploymentCheckUpConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pre - employment check up", "pre-employment check up", "pre employment check up", "pre-employment medical check up"],
    schemaName: "Pre - Employment Check Up",
    sampleType: "Multiple Specimens / Employer-Defined",
    sampleTypePattern: /^(multiple|blood|urine|employer)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureOralPrecancerEarlyDetectionConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["precancer&earlydetectionoforal", "precancer & early detection of oral", "oral precancer and early detection", "oral early detection"],
    schemaName: "Precancer&EarlyDetectionoforal",
    sampleType: "Oral Cavity Examination / Specimen as Applicable",
    sampleTypePattern: /^(oral|buccal|mucosal|mouth|multiple)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePregnancyElisaTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pregnancy elisa test", "pregnancy elisa", "hcg elisa"],
    schemaName: "Pregnancy Elisa Test",
    sampleType: "Serum or Urine",
    sampleTypePattern: /^(serum|plasma|urine)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureRbcWbcMorphologyConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["rbc / wbc morphology", "rbc/wbc morphology", "rbc wbc morphology", "red cell white cell morphology"],
    schemaName: "RBC / WBC Morphology",
    sampleType: "EDTA Whole Blood / Peripheral Blood Film",
    sampleTypePattern: /^(edta|whole blood|peripheral blood|blood)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureRbcFragilityTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["rbc fragility test", "osmotic fragility test", "red cell fragility test", "rbc osmotic fragility"],
    schemaName: "RBC Fragility Test",
    sampleType: "EDTA Whole Blood",
    sampleTypePattern: /^(edta|whole blood|blood)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureRectalSwabGramStainConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["rectal swab gram stain", "rectal gram stain", "gram stain rectal swab"],
    schemaName: "Rectal Swab Gram Stain",
    sampleType: "Rectal Swab",
    sampleTypePattern: /^(rectal|anorectal|swab)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureRenalKidneyProfileConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["renal (kidney) profile", "renal kidney profile", "renal profile", "kidney profile"],
    schemaName: "Renal (Kidney) Profile",
    sampleType: "Serum / Plasma and Urine as Ordered",
    sampleTypePattern: /^(serum|plasma|blood|urine|multiple)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureRespiratorySyncytialVirusConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["respiratory syncytial virus (rsv)", "respiratory syncytial virus", "rsv"],
    schemaName: "Respiratory Syncytial Virus (RSV)",
    sampleType: "Nasopharyngeal Swab",
    sampleTypePattern: /^(nasopharyngeal|nasal|respiratory|throat)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureHistologySlideReviewConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["review for histology slide", "histology slide review", "review histology slide"],
    schemaName: "Review for Histology Slide",
    sampleType: "Histology Slides / Referred Material",
    sampleTypePattern: /^(histology|slide|tissue|referred)/i,
    placeholderNames: ["clinical history", "diagnosis", "gross description", "microscopic description", "note", "specimen", "result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureRheumaticFeverProfileConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["rheumatic fever profile", "acute rheumatic fever profile", "arf profile"],
    schemaName: "Rheumatic Fever Profile",
    sampleType: "Serum / Blood and Throat Swab as Ordered",
    sampleTypePattern: /^(serum|plasma|blood|throat|swab|multiple)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureRheumatoidProfileConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["rheumatoid profile", "rheumatoid arthritis profile", "ra profile"],
    schemaName: "Rheumatoid Profile",
    sampleType: "Serum / Blood as Ordered",
    sampleTypePattern: /^(serum|plasma|blood|multiple)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureRubellaIggConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["rubella igg", "rubella virus igg", "rubella antibody igg"],
    schemaName: "Rubella IgG",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureShbgConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["shbg (sex hormone binding globulin)", "shbg", "sex hormone binding globulin"],
    schemaName: "SHBG (Sex Hormone Binding Globulin)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSemenCultureConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["semen culture", "semen culture and sensitivity", "spermoculture"],
    schemaName: "Semen Culture",
    sampleType: "Semen",
    sampleTypePattern: /^(semen|seminal)/i,
    placeholderNames: ["culture result", "organism isolated", "antibiotic sensitivity", "comments", "comment", "remarks", "result", "findings", "impression"],
  });
}

async function ensureSeminalFluidCultureSensitivityConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["seminal fluid for culture & sensitivity", "seminal fluid for culture and sensitivity", "seminal fluid culture & sensitivity", "seminal fluid culture and sensitivity"],
    schemaName: "Seminal Fluid for Culture & Sensitivity",
    sampleType: "Seminal Fluid / Semen",
    sampleTypePattern: /^(seminal|semen)/i,
    placeholderNames: ["culture result", "organism isolated", "drug sensitivity", "antibiotic sensitivity", "antimicrobial susceptibility", "comments", "comment", "remarks", "result", "findings", "impression"],
  });
}

async function ensureSputumCultureSensitivityConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["sputum culture & sensitivity", "sputum culture and sensitivity", "sputum culture sensitivity", "sputum c/s"],
    schemaName: "Sputum Culture & Sensitivity",
    sampleType: "Sputum",
    sampleTypePattern: /^(sputum|respiratory|lower respiratory)/i,
    placeholderNames: ["afb culture result", "culture result", "organism isolated", "drug sensitivity", "antibiotic sensitivity", "antimicrobial susceptibility", "comments", "comment", "remarks", "result", "findings", "impression"],
  });
}

async function ensureSputumCultureNonAfbConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["sputum culture (non afb)", "sputum culture non afb", "non afb sputum culture", "sputum bacterial culture"],
    schemaName: "Sputum Culture (Non AFB)",
    sampleType: "Sputum",
    sampleTypePattern: /^(sputum|respiratory|lower respiratory)/i,
    placeholderNames: ["culture result", "organism isolated", "drug sensitivity", "antibiotic sensitivity", "antimicrobial susceptibility", "comments", "comment", "remarks", "result", "findings", "impression"],
  });
}

async function ensureSputumGramStainConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["sputum gram stain", "gram stain sputum", "sputum gram staining"],
    schemaName: "Sputum Gram Stain",
    sampleType: "Sputum",
    sampleTypePattern: /^(sputum|respiratory|lower respiratory)/i,
    placeholderNames: ["findings", "impression", "comments", "comment", "remarks", "result"],
  });
}

async function ensureSputumRespiratoryExaminationConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["sputum re (leishman stain + gram)", "sputum re leishman stain gram", "sputum respiratory examination"],
    schemaName: "Sputum RE (Leishman Stain + Gram)",
    sampleType: "Sputum",
    sampleTypePattern: /^(sputum|respiratory|lower respiratory)/i,
    placeholderNames: ["findings", "impression", "comments", "comment", "remarks", "result"],
  });
}

async function ensureStoneAnalysisConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["stone analysis (urinary / gall bladder)", "stone analysis urinary gall bladder", "stone analysis", "calculus analysis"],
    schemaName: "Stone Analysis (Urinary / Gall Bladder)",
    sampleType: "Stone / Calculus",
    sampleTypePattern: /^(stone|calculus|urinary|renal|kidney|gall|biliary)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureStoolObtConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["stool obt", "stool occult blood test", "faecal occult blood test", "fecal occult blood test"],
    schemaName: "Stool OBT",
    sampleType: "Stool",
    sampleTypePattern: /^stool/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureStoolObtRoutineExaminationThreeDayConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["stool obt + re (3 days)", "stool obt re 3 days", "stool occult blood routine examination 3 days"],
    schemaName: "Stool OBT + RE (3 Days)",
    sampleType: "Stool",
    sampleTypePattern: /^stool/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureStoolOpcConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["stool opc", "stool ova parasite cyst", "stool ova cysts parasites"],
    schemaName: "Stool OPC",
    sampleType: "Stool",
    sampleTypePattern: /^stool/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureStoolRoutineExaminationReducingSubstancesPhConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["stool re + red sub + ph", "stool re red sub ph", "stool routine examination reducing substances ph"],
    schemaName: "Stool RE + Red Sub + pH",
    sampleType: "Stool",
    sampleTypePattern: /^stool/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSeminalFluidGramStainConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["seminal fluid for gram stain", "seminal fluid gram stain", "semen gram stain"],
    schemaName: "Seminal Fluid for Gram Stain",
    sampleType: "Seminal Fluid / Semen",
    sampleTypePattern: /^(seminal|semen)/i,
    placeholderNames: ["findings", "impression", "comments", "comment", "remarks", "result"],
  });
}

async function ensureSeminalGermCellStudyConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["seminal germ cell study", "semen immature germ cell study", "semen round cell study"],
    schemaName: "Seminal Germ Cell Study",
    sampleType: "Seminal Fluid / Semen",
    sampleTypePattern: /^(seminal|semen)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSerologyViralMarkerConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["serology/viral marker", "serology viral marker", "viral marker", "viral markers", "viral serology marker"],
    schemaName: "Serology/Viral Marker",
    sampleType: "Serum / Plasma",
    sampleTypePattern: /^(serum|plasma|blood)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSexChromatinStudyConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["sex chromatin study", "sex chromatin test", "barr body study"],
    schemaName: "Sex Chromatin Study",
    sampleType: "Buccal Smear / Submitted Cellular Specimen",
    sampleTypePattern: /^(buccal|oral|smear|cellular|submitted)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSolubleLiverAntigenAntibodyConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["soluble liver antigen (sla) antibody", "soluble liver antigen antibody", "anti-sla antibody", "anti-sla"],
    schemaName: "Soluble Liver Antigen (SLA) Antibody",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSpirometryConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["spirometry", "spirometery", "pulmonary function test spirometry"],
    schemaName: "Spirometry",
    sampleType: "Pulmonary Function Test",
    sampleTypePattern: /^(pulmonary|respiratory|spirometr|pft)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSemenFructoseConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["semen for fructose", "semen fructose", "fructose semen"],
    schemaName: "Semen for Fructose",
    sampleType: "Semen / Seminal Plasma",
    sampleTypePattern: /^(semen|seminal)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSeminalFluidAfbStainConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["seminal fluid for afb stain", "semen afb stain", "seminal fluid afb stain"],
    schemaName: "Seminal Fluid for AFB Stain",
    sampleType: "Seminal Fluid / Semen",
    sampleTypePattern: /^(seminal|semen)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePreOperativeProfileConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pre - operative profile", "pre-operative profile", "pre operative profile", "pre op profile"],
    schemaName: "Pre - Operative Profile",
    sampleType: "Multiple Specimens / Procedure-Defined",
    sampleTypePattern: /^(multiple|blood|urine|procedure)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePreCathProfileConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pre cath profile", "pre-cath profile", "pre cath", "pre catheterization profile"],
    schemaName: "Pre Cath Profile",
    sampleType: "Multiple Specimens / Procedure-Defined",
    sampleTypePattern: /^(multiple|blood|urine|procedure)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensurePreMarriageProfileConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["pre-marriage profile", "pre marriage profile", "premarital profile", "pre-marital profile"],
    schemaName: "Pre-Marriage Profile",
    sampleType: "Multiple Specimens / Request-Defined",
    sampleTypePattern: /^(multiple|blood|urine|request)/i,
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureComplementFixationTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cft (complete fixsation test)", "cft (complete fixation test)", "complement fixation test", "complimentfixsation test", "compliment fixsation test"],
    schemaName: "ComplimentFixsation Test",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureBilateralConjunctivalSwabTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["conjswabbotheye", "conj swab both eye", "conjunctival swab both eye", "bilateral conjunctival swab"],
    schemaName: "ConjSwabBothEye",
    sampleType: "Bilateral Conjunctival Swabs",
    sampleTypePattern: /^(conjunctival|eye|ocular|bilateral)/i,
  });
}

async function ensureRightConjunctivalSwabCultureTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["conjswabcsrteye", "conj swab c/s rt eye", "conjunctival swab c/s right eye", "right conjunctival swab culture & sensitivity"],
    schemaName: "ConjSwabC/SRtEye",
    sampleType: "Right Conjunctival Swab",
    sampleTypePattern: /^(conjunctival|right eye|eye|ocular)/i,
  });
}

async function ensureConjunctivalSwabCultureTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["conjunctival swab culture", "conj swab culture", "conjunctival swab culture & sensitivity"],
    schemaName: "Conjunctival Swab Culture",
    sampleType: "Conjunctival Swab",
    sampleTypePattern: /^(conjunctival|eye|ocular)/i,
  });
}

async function ensureCeruloplasminTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["ceruloplasmin", "ceruloplasmin, serum"], schemaName: "Ceruloplasmin", sampleType: "Serum", sampleTypePattern: /^serum/i,
  });
}

async function ensureUrineCopper24HourTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["coppe (24 hrs.urine)", "copper (24 hrs. urine)", "copper (24 hrs urine)", "copper, 24-hour urine", "copper 24 hour urine"],
    schemaName: "Coppe (24 hrs.urine)",
    sampleType: "24-Hour Urine",
    sampleTypePattern: /^(24|urine)/i,
  });
}

async function ensureRandomUrineCopperTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["copper(urine)", "copper (urine)", "copper, urine", "urine copper", "copper random urine"],
    schemaName: "Copper(Urine)",
    sampleType: "Random Urine",
    sampleTypePattern: /^(random|urine)/i,
  });
}

async function ensureEveningCortisolTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cortisol (evening)", "evening cortisol", "pm cortisol", "cortisol pm"],
    schemaName: "Cortisol (Evening)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureMidnightCortisolTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cortisol (midnight)", "midnight cortisol", "late night cortisol", "late-night cortisol"],
    schemaName: "Cortisol (Midnight)",
    sampleType: "",
    sampleTypePattern: /^(serum|saliva|plasma)/i,
  });
}

async function ensureMorningEveningCortisolTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cortisol (morning&evening)", "cortisol (morning & evening)", "morning evening cortisol", "am and pm cortisol"],
    schemaName: "Cortisol (Morning&Evening)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureMorningCortisolTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cortisol (morning)", "morning cortisol", "am cortisol", "cortisol am"],
    schemaName: "Cortisol (Morning)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureMorningEveningMidnightCortisolTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cortisol (morning,evening &midnight)", "cortisol (morning, evening & midnight)", "morning evening midnight cortisol", "am pm midnight cortisol"],
    schemaName: "Cortisol (Morning,Evening &Midnight)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma|saliva)/i,
  });
}

async function ensureCryoglobulinsScreeningTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cryoglobulins screening test", "cryoglobulin screening test", "cryoglobulins screen", "cryoglobulin screen", "cryoglobulin test"],
    schemaName: "Cryoglobulins Screening Test",
    sampleType: "Serum",
    sampleTypePattern: /^serum/i,
  });
}

async function ensureGndCultureTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cultureforg.n.d", "culture for g.n.d", "culture for gnd", "culture for gram negative diplococci", "gnd culture", "gonococcal culture"],
    schemaName: "CultureforG.N.D",
    sampleType: "Genital / Mucosal Swab",
    sampleTypePattern: /^(genital|cervical|endocervical|urethral|vaginal|rectal|pharyngeal|conjunctival|mucosal)/i,
  });
}

async function ensureGonorrheaTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["gonorrhea", "gonorrhoea", "gonorrhea test", "gonorrhoea test"],
    schemaName: "Gonorrhea",
    sampleType: "Swab / Urine",
    sampleTypePattern: /^(swab|urine|urethral|endocervical|cervical|vaginal|rectal|pharyngeal|conjunctival|genital|mucosal)/i,
  });
}

async function ensureUrethralDischargeGramStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["gram stain of urethral discharge", "urethral discharge gram stain", "gram stain urethral discharge"],
    schemaName: "Gram Stain Of Urethral Discharge",
    sampleType: "Urethral discharge",
    sampleTypePattern: /^urethral/i,
    placeholderNames: ["findings", "impression", "comments", "result"],
  });
}

async function ensureGeneralGramStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["gram stain of smears", "gram stain of smear", "gram stain smears", "gram smear examination"],
    schemaName: "Gram Stain of Smears",
    sampleType: "Specify specimen / collection site",
    placeholderNames: ["findings", "impression", "comments", "result"],
  });
}

async function ensureGeneralHealthCheckUpTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["general health check up", "general health checkup", "general health check", "health check up"],
    schemaName: "General Health Check Up",
    sampleType: "Blood / Urine, as ordered",
  });
}

async function ensureCysticFibrosisGeneMutationTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cystic fibrosis (cf) gene mutation", "cystic fibrosis gene mutation", "cftr gene mutation", "cftr mutation analysis", "cystic fibrosis mutation analysis"],
    schemaName: "Cystic Fibrosis (CF) Gene Mutation",
    sampleType: "Whole Blood",
    sampleTypePattern: /^(whole blood|blood|buccal|saliva|dna)/i,
  });
}

async function ensureCmvIggTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cytomegalovirus (cmv) igg", "cytomegalovirus igg", "cmv igg", "cmv antibody igg"],
    schemaName: "Cytomegalovirus (CMV) IgG",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureCervicalPapSmearTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cervical smearforpapstain", "cervical smear for pap stain", "cervical smear pap stain", "cervical pap smear", "cervical cytology pap smear"],
    schemaName: "Cervical SmearforPAPStain", sampleType: "Cervical Smear", sampleTypePattern: /^(cervical|cervico)/i,
  });
}

async function ensureUlcerSmearPapTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["ulcer smear for pap", "ulcer smear pap", "ulcer smear for papanicolaou", "ulcer cytology pap stain"],
    schemaName: "Ulcer Smear for PAP",
    sampleType: "Ulcer smear / exfoliative cytology specimen",
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensure17HydroxyprogesteroneTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["17-oh progesterone", "17-hydroxyprogesterone", "17 hydroxyprogesterone", "17-hydroxyprogesterone, serum", "17-alpha hydroxyprogesterone", "17-ohp"],
    schemaName: "17-OH Progesterone",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|blood)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureWoundSwabGramStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["wound swab gram stain", "wound swab for gram stain", "wound gram stain", "gram stain wound swab"],
    schemaName: "Wound Swab Gram Stain",
    sampleType: "Wound Swab",
    sampleTypePattern: /^(wound|swab)/i,
    placeholderNames: ["result", "result / findings", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureWoundSwabAfbStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["wound swab afb stain", "wound swab for afb stain", "wound afb stain", "afb stain wound swab"],
    schemaName: "Wound Swab AFB Stain",
    sampleType: "Wound Swab",
    sampleTypePattern: /^(wound|swab)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureWellWomenProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["well women profile", "wellwomenprofile", "well woman profile", "wellwomanprofile"],
    schemaName: "Well Women Profile",
    sampleType: "EDTA whole blood and serum/plasma, as required by selected tests",
    sampleTypePattern: /^(blood|whole blood|edta|serum|plasma)/i,
    placeholderNames: ["result", "result / findings", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureWeilFelixTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["well felix test", "weil felix test", "weil-felix test", "weil felix", "weil-felix", "well felix"],
    schemaName: "Well Felix Test",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|blood)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureVanDenBerghReactionTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["vanden burgh reaction", "van den burgh reaction", "vanden bergh reaction", "van den bergh reaction", "van den bergh test", "van den burgh test"],
    schemaName: "Vanden Burgh Reaction",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma|blood)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureValproateLevelTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["valporic acid (sodium valproate)", "valproic acid (sodium valproate)", "valproic acid", "valporic acid", "sodium valproate", "valproate level"],
    schemaName: "Valporic Acid (Sodium valproate)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma|blood)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureVaginalSwabGramStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["vaginal swab gram stain", "vaginal swab for gram stain", "vaginal gram stain", "gram stain vaginal swab", "vaginal swab for fram stain"],
    schemaName: "Vaginal Swab Gram Stain",
    sampleType: "Vaginal Swab",
    sampleTypePattern: /^(vaginal|high vaginal|swab)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureVaginalSwabAfbStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["vaginal swab afb stain", "vaginal swab for afb stain", "vaginal afb stain", "afb stain vaginal swab"],
    schemaName: "Vaginal Swab AFB Stain",
    sampleType: "Vaginal Swab",
    sampleTypePattern: /^(vaginal|high vaginal|swab)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureVaginalCervicalSwabTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["vaginal / cervical swab", "vaginal/cervical swab", "vaginal / cervical swabs", "cervical / vaginal swab"],
    schemaName: "Vaginal / Cervical swab",
    sampleType: "Swab (record vaginal or cervical collection site)",
    sampleTypePattern: /^(swab|vaginal|cervical|endocervical|high vaginal)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureUroflowmetryTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["uroflowmetry", "uroflowmetry test", "urinary flow rate study"],
    schemaName: "Uroflowmetry",
    sampleType: "N/A (non-invasive uroflowmetry)",
    sampleTypePattern: /^(n\/?a|not applicable|none|urine)/i,
    placeholderNames: ["clinical details", "findings", "impression", "advice", "result", "comments", "comment", "remarks"],
  });
}

async function ensureUrinePhTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urine ph", "urineph", "ph (urine)", "ph, urine", "urine ph test", "ph urine test"],
    schemaName: "Urine pH",
    sampleType: "Urine",
    sampleTypePattern: /^(urine|random urine|spot urine)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureUrineUrobilinogenTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urine urobilinogen", "urineurobilinogen", "urobilinogen (urine)", "urobilinogen, urine", "urobilinogen urine test"],
    schemaName: "Urine Urobilinogen",
    sampleType: "Urine",
    sampleTypePattern: /^(urine|random urine|spot urine)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureUrineSugarTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urine sugar", "urinesugar", "urine sugar test", "sugar (urine)", "unnesugar"],
    schemaName: "Urine Sugar",
    sampleType: "Urine",
    sampleTypePattern: /^(urine|random urine|spot urine)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureUrineReducingSubstancesTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urine reducing substance", "urine reducing substances", "reducing substances (urine)", "urine for reducing substances", "urineredusing substence", "urineredusingsubstence", "urnineredusing substance", "urnineredusingsubstance"],
    schemaName: "Urine Reducing Substance",
    sampleType: "Urine",
    sampleTypePattern: /^(urine|random urine|spot urine)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureUrineRoutineTestConfiguration(db = { all, get, run, transaction }) {
  await ensureBlankReportFormatConfiguration(db, {
    names: ["urine re (routine examination)", "urine re", "urinere", "urine routine examination", "routine urine examination", "urinalysis"],
    schemaName: "Urine RE (Routine Examination)",
    sampleType: "Urine",
    sampleTypePattern: /^(urine|random urine|spot urine|midstream urine|clean[ -]catch urine)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
  await addUrineRoutineOptionalFields(db);
}

async function addUrineRoutineOptionalFields(db = { all, get, run, transaction }) {
  // Add the four new optional fields only to the unchanged legacy field list.
  // In particular, never replace a lab's own field list or reference ranges.
  const fields = getFallbackReportParameters({ name: "Urine RE (Routine Examination)" });
  const oldFields = fields.slice(0, -4);
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('urine re (routine examination)', 'urine re', 'urinere', 'urine routine examination', 'routine urine examination', 'urinalysis')");
  for (const test of tests) {
    if (String(test.report_body || '').trim() || (String(test.sample_type || '').trim() && !/^(urine|random urine|spot urine|midstream urine|clean[ -]catch urine)/i.test(test.sample_type))) continue;
    const existing = await db.all('SELECT parameter_name FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC', [test.id]);
    if (existing.length !== oldFields.length || existing.some((p, i) => p.parameter_name !== oldFields[i].parameterName)) continue;
    await db.transaction(async () => {
      for (const [i, field] of fields.slice(-4).entries()) {
        await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit, field.normalRange, oldFields.length + i + 1]);
      }
    });
  }
}

async function ensure24HourUrineProteinTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urine protein 24 hours", "urine protein 24 hour", "24 hrs. urinary protein", "24 hrs urinary protein", "24-hour urinary protein", "24 hour urinary protein", "24 hour urine protein", "protein (24 hour urine)", "total protein (24 hour urine)"],
    schemaName: "Urine Protein 24 Hours",
    sampleType: "24-hour urine collection",
    sampleTypePattern: /^(urine$|24[ -]?(hour|hr)|timed urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureUrineProteinAlbuminTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urine protein / albumin", "urine protein/albumin", "urineprotein/albumin", "unneprotein/albumin", "unneproteinalbumin", "protein / albumin (urine)"],
    schemaName: "Urine Protein / Albumin",
    sampleType: "Urine",
    sampleTypePattern: /^(urine|random urine|spot urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureUrinePregnancyTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urine pregnancy test", "pregnancy test (urine)", "unnepregnancytest", "urine hcg qualitative", "hcg (urine), qualitative"],
    schemaName: "Urine Pregnancy Test",
    sampleType: "Urine",
    sampleTypePattern: /^(urine|random urine|spot urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureUrinePorphobilinogenTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urine porphobilinogen", "porphobilinogen (urine)", "porphobilinogen, urine", "porphobilinogen (pbg), urine", "urine pbg", "pbg (urine)"],
    schemaName: "Urine Porphobilinogen",
    sampleType: "Urine (protect from light; record collection type)",
    sampleTypePattern: /^(urine|random urine|spot urine|24[ -]?(hour|hr)|timed urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureUrineObtThreeDayTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urine obt (3 consecutive days)", "urine obt (three consecutive days)", "urine occult blood (3 consecutive days)", "urine occult blood test (3 days)"],
    schemaName: "Urine OBT (3 Consecutive days)",
    sampleType: "Urine (three separately collected samples)",
    sampleTypePattern: /^(urine|random urine|spot urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureUrinaryVmaTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urinary v m a", "urinary vma", "urine vma", "vma (urine)", "vma (24 hour urine)", "vanillylmandelic acid, urine", "vanillylmandelic acid (24 hour urine)", "vanillylmandelic acid (vma), urine"],
    schemaName: "Urinary V M A",
    sampleType: "24-hour urine collection",
    sampleTypePattern: /^(urine$|24[ -]?(hour|hr)|timed urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureUrinary17KetosteroidTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urinary 17 ketosteroid", "urinary 17 ketosteroids", "urinary 17-ketosteroid", "urinary 17-ketosteroids", "urine 17 ketosteroids", "17-ketosteroids, urine", "17-ketosteroids (24 hour urine)", "17-ks urine"],
    schemaName: "Urinary 17 Ketosteroid",
    sampleType: "24-hour urine collection",
    sampleTypePattern: /^(urine$|24[ -]?(hour|hr)|timed urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureRandomUrineUricAcidTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["uric acid(urine)", "uric acid (urine)", "urine uric acid", "random urine uric acid", "uric acid (random urine)", "uric acid random urine", "uric acid, random urine"],
    schemaName: "Uric Acid(Urine)",
    sampleType: "Random urine",
    sampleTypePattern: /^(urine$|random urine|spot urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensure24HourUrineUricAcidTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["uric acid(24 hrs urine)", "uric acid (24 hrs urine)", "uric acid(24 hrs. urine)", "uric acid (24 hrs. urine)", "uric acid (24 hour urine)", "uric acid (24 hours urine)", "24 hour urine uric acid", "urine uric acid 24 hour"],
    schemaName: "Uric Acid(24 hrs Urine)",
    sampleType: "24-hour urine collection",
    sampleTypePattern: /^(urine|24[ -]?(hour|hr)|timed urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensure24HourUrineUreaTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urea(24 hrs. urine)", "urea (24 hrs. urine)", "urea (24 hrs urine)", "urea (24 hour urine)", "urea (24 hours urine)", "24 hour urine urea", "urine urea 24 hour"],
    schemaName: "Urea(24 hrs. Urine)",
    sampleType: "24-hour urine collection",
    sampleTypePattern: /^(urine|24[ -]?(hour|hr)|timed urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureUrethralDischargeCultureSensitivityTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urethral discharge c/s", "urethral discharge culture & sensitivity", "urethral discharge culture and sensitivity", "urethral discharge culture sensitivity"],
    schemaName: "Urethral Discharge C/S",
    sampleType: "Urethral discharge / swab",
    sampleTypePattern: /^(urethral|swab)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureUrineAcetoneTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urine acetone", "unine acetone", "urineacetone", "unineacetone", "acetone (urine)", "acetone urine"],
    schemaName: "Urine Acetone",
    sampleType: "Urine",
    sampleTypePattern: /^(urine|random urine|spot urine)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureCervicalSwabGramStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cervical swabgramstain", "cervical swab gram stain", "cervical gram stain", "endocervical swab gram stain"],
    schemaName: "Cervical SwabGramStain", sampleType: "Cervical Swab", sampleTypePattern: /^(cervical|endocervical|cervico)/i,
  });
}

async function ensureCervicalSwabAfbStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cervical swabafbstain", "cervical swab afb stain", "cervical afb smear", "endocervical swab afb stain"],
    schemaName: "Cervical SwabAFBStain", sampleType: "Cervical Swab", sampleTypePattern: /^(cervical|endocervical|cervico)/i,
  });
}

async function ensureChikungunyaIggTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["chikungunya igg", "chikungunya virus igg", "anti chikungunya igg"],
    schemaName: "Chikungunya IgG", sampleType: "Serum", sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureChikungunyaIgmTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["chikungunya igm", "chikungunya virus igm", "anti chikungunya igm"],
    schemaName: "Chikungunya IgM", sampleType: "Serum", sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureChlamydiaAntibodyIggIgmTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["chlamydia antibody igg & igm", "chlamydia antibody igg and igm", "chlamydia igg & igm", "chlamydia trachomatis igg & igm"],
    schemaName: "Chlamydia Antibody IgG & IgM", sampleType: "Serum", sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureChlamydiaAntigenTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["chlamydia antigen", "chlamydia trachomatis antigen", "ct antigen"],
    schemaName: "Chlamydia Antigen", sampleType: "Swab", sampleTypePattern: /^(swab|cervical|endocervical|vaginal|urethral|ocular|conjunctival)/i,
  });
}

async function ensureRandomUrineChlorideTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["chloride (random)", "random urine chloride", "urine chloride random"],
    schemaName: "Chloride (Random)", sampleType: "Random Urine", sampleTypePattern: /^(random urine|urine)/i,
  });
}

async function ensureSerumChlorideTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["chloride (serum)", "serum chloride", "plasma chloride"],
    schemaName: "Chloride (Serum)", sampleType: "Serum", sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensure24HourUrineChlorideTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["chloride (24 hrs. urine)", "chloride (24 hrs urine)", "chloride 24 hour urine", "24 hour urine chloride"],
    schemaName: "Chloride (24 hrs. Urine)", sampleType: "24h Urine", sampleTypePattern: /^(24\s*(h|hr|hour)|timed urine)/i,
  });
}

async function ensureTotalCholesterolTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["cholesterol -total", "cholesterol - total", "total cholesterol", "cholesterol total", "cholesterol"],
    schemaName: "Cholesterol -Total", sampleType: "Serum", sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureCsfFluidAfbStainTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('csffluidforafbstain', 'csf fluid for afb stain', 'csf fluid afb stain', 'afb stain, csf', 'csf afb stain', 'cerebrospinal fluid afb stain')"
  );
  const fields = getFallbackReportParameters({ name: "CSF Fluid for AFB Stain" });

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^(csf|cerebrospinal|spinal fluid)/i.test(test.sample_type)) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Cerebrospinal Fluid (CSF)", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureUrethralSwabAfbTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["urethral swab afb stain", "urethral swab for afb", "urethral afb stain", "afb stain urethral swab"],
    schemaName: "Urethral Swab AFB Stain",
    sampleType: "Urethral swab",
    sampleTypePattern: /^(urethral|swab)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureThroatSwabAfbTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["throat swab for afb", "throat swab afb stain", "throat afb stain", "afb stain throat swab"],
    schemaName: "Throat Swab for AFB",
    sampleType: "Throat Swab",
    sampleTypePattern: /^(throat|pharyngeal)/i,
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureCsfFluidGramStainTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('csffluidforgramstain', 'csf fluid for gram stain', 'csf fluid gram stain', 'gram stain, csf', 'csf gram stain', 'cerebrospinal fluid gram stain')"
  );
  const fields = getFallbackReportParameters({ name: "CSF Fluid for Gram Stain" });

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^(csf|cerebrospinal|spinal fluid)/i.test(test.sample_type)) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Cerebrospinal Fluid (CSF)", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureJointFluidGramStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["joint fluid for gram stain", "joint fluid gram stain", "gram stain joint fluid", "synovial fluid gram stain"],
    schemaName: "Joint Fluid for Gram Stain",
    sampleType: "Joint (Synovial) Fluid",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureBodyFluidBiochemistryTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('body fluids biochemistry', 'body fluid biochemistry')"
  );
  const fields = getFallbackReportParameters({ name: "Body Fluids Biochemistry" });

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^body\s*fluid\b/i.test(test.sample_type)) continue;
    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundled) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Body Fluid", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureBodyFluidSpecificGravityTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('bodyfluidsforspecificgravity', 'bodyfluids for specificgravity', 'body fluids for specific gravity', 'body fluid for specific gravity', 'body fluid specific gravity')"
  );
  const fields = getFallbackReportParameters({ name: "Body Fluids for Specific Gravity" });

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^body\s*fluid\b/i.test(test.sample_type)) continue;
    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundled) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Body Fluid", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureJointFluidSpecificGravityTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["joint fluid for specific gravity", "joint fluid specific gravity", "specific gravity joint fluid", "synovial fluid specific gravity"],
    schemaName: "Joint Fluid for Specific Gravity",
    sampleType: "Joint (Synovial) Fluid",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureCpkWithCkMbTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('cpkwith ck-mb', 'cpk with ck-mb', 'cpk with ck mb', 'cpk with ckmb', 'creatine phosphokinase with ck-mb')"
  );
  const fields = getFallbackReportParameters({ name: "CPK with CK-MB" });
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^serum\b/i.test(test.sample_type)) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`, [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureCmvIgmIggTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('cmv (cytomegalovirus) igm & igg', 'cytomegalovirus (cmv) igg & igm', 'cytomegalovirus (cmv) igm & igg', 'cytomegalovirus igm & igg', 'cmv igg & igm')"
  );
  const fields = getFallbackReportParameters({ name: "CMV (Cytomegalovirus) IgM & IgG" });

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^serum\b/i.test(test.sample_type)) continue;
    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundled) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureComplementC3TestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('c3 (complement-3)', 'c3 complement 3', 'c3 complement', 'complement c3')"
  );
  const fields = getFallbackReportParameters({ name: "C3 (Complement-3)" });

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^serum\b/i.test(test.sample_type)) continue;
    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundled) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureComplementC4TestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('c4 (complement-4)', 'c4 complement 4', 'c4 complement', 'complement c4')"
  );
  const fields = getFallbackReportParameters({ name: "C4 (Complement-4)" });

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^serum\b/i.test(test.sample_type)) continue;
    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundled) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureCancaAntiPr3TestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('c anca (anti-pr3)', 'canca (anti-pr3)', 'canca anti-pr3', 'anti-pr3', 'proteinase 3 antibody', 'proteinase 3 antibodies')"
  );
  const fields = getFallbackReportParameters({ name: "C ANCA (Anti-PR3)" });

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^serum\b/i.test(test.sample_type)) continue;
    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get(
      "SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1",
      [test.id, test.id]
    );
    if (bundled) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureCreatinineClearanceTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('cct (creatinine clearance test)', 'creatinine clearance test', 'creatinine clearance')"
  );
  const fields = getFallbackReportParameters({ name: "CCT (Creatinine Clearance Test)" });
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^(serum\s*(?:&|and)\s*(?:24\s*(?:h|hour)s?\s*)?urine|serum.*urine)/i.test(test.sample_type)) continue;
    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id]);
    if (bundled) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`, [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum & 24h Urine", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?, calculation_formula = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, field.entryMode, field.calculationFormula, index + 1, parameters[0].id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, display_order)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, field.entryMode, field.calculationFormula, index + 1]
          );
        }
      }
    });
  }
}

async function ensureCd3LymphocyteTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('cd3lymphocyte', 'cd3 lymphocyte', 'cd 3 lymphocyte', 'cd3 t lymphocyte', 'cd3 t cell', 'cd3 t cell count')"
  );
  const fields = getFallbackReportParameters({ name: "CD3Lymphocyte" });
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/(?:edta\s*)?(?:whole\s*)?blood/i.test(test.sample_type)) continue;
    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id]);
    if (bundled) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`, [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["EDTA Whole Blood", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?", [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]);
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureCd4LymphocyteTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('cd4lymphocyte', 'cd4 lymphocyte', 'cd 4 lymphocyte', 'cd4 t lymphocyte', 'cd4 t cell', 'cd4 t cell count')"
  );
  const fields = getFallbackReportParameters({ name: "CD4Lymphocyte" });
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/(?:edta\s*)?(?:whole\s*)?blood/i.test(test.sample_type)) continue;
    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id]);
    if (bundled) continue;
    const parameters = await db.all(`SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`, [test.id]);
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["EDTA Whole Blood", test.id]);
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?", [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]);
        } else {
          await db.run(`INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)`, [test.id, field.parameterName, field.unit, field.normalRange, index + 1]);
        }
      }
    });
  }
}

async function ensureBronchialWashingCultureSensitivityTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('bronchial washing for c/s', 'bronchialwashingfor c/s', 'bronchial washing culture and sensitivity', 'bronchial washing culture & sensitivity')"
  );
  const fields = getFallbackReportParameters({ name: "Bronchial Washing for C/S" });
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (String(test.sample_type || "").trim() && !/^bronchial\s*washing\b/i.test(test.sample_type)) continue;
    const used = await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id]);
    if (used) continue;
    const bundled = await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id]);
    if (bundled) continue;
    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`, [test.id]
    );
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && !String(parameters[0].unit || "").trim()
      && !String(parameters[0].normal_range || "").trim()
      && !String(parameters[0].calculation_formula || "").trim()
      && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Bronchial Washing", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (placeholder && index === 0) {
          await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?", [field.parameterName, field.unit, field.normalRange, index + 1, parameters[0].id]);
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureBoneMarrowCytologyTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Bone Marrow Cytology"],
    createName: "Bone Marrow Cytology",
    createCode: "BONEMARROWCYTOLOGY001",
    category: "Haematology",
    sampleType: "Bone Marrow Aspirate",
    turnaroundHours: 24,
    parameters: [
      { name: "Specimen / Aspirate Site", aliases: ["Specimen", "Aspirate Site"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Collection Date / Time", aliases: ["Collection Date and Time", "Collection Time"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Clinical Details / Indication", aliases: ["Clinical History", "Clinical Details", "Indication"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Aspirate Quality / Adequacy", aliases: ["Aspirate Adequacy", "Gross Description", "Adequacy"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Peripheral Blood Counts", aliases: ["Blood Counts", "CBC Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Peripheral Blood Smear", aliases: ["Peripheral Smear", "Blood Smear Description"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Marrow Particles / Cellularity", aliases: ["Particles / Cellularity", "Cellularity"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Nucleated Differential / Myelogram", aliases: ["Differential Count / Myelogram", "Myelogram", "Differential Count"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Total Nucleated Cells Counted", aliases: ["Total Cells Counted", "Cells Counted"], unit: "cells", normalRange: "", entryMode: "manual" },
      { name: "Myeloid : Erythroid Ratio", aliases: ["M:E Ratio", "Myeloid Erythroid Ratio"], unit: "", normalRange: "Laboratory-validated / age-specific", entryMode: "manual" },
      { name: "Blasts (%)", aliases: ["Blast Percentage", "Blasts"], unit: "%", normalRange: "Laboratory-validated / classification-specific", entryMode: "manual" },
      { name: "Erythropoiesis", aliases: ["Erythroid Series"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Granulopoiesis / Myelopoiesis", aliases: ["Granulopoiesis", "Myelopoiesis", "Myeloid Series"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Megakaryocytes", aliases: ["Megakaryopoiesis"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Lymphocytes / Plasma Cells", aliases: ["Lymphocytes and Plasma Cells", "Lymphocytes", "Plasma Cells"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Other / Abnormal Cells or Infiltrates", aliases: ["Abnormal Cells", "Other Cells", "Infiltrates"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Detailed Morphologic Description", aliases: ["Morphologic Description", "Microscopic Description", "Microscopy"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Iron Stain / Stores", aliases: ["Iron Stain", "Iron Stores"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Cytochemistry / Ancillary Studies", aliases: ["Cytochemistry", "Ancillary Studies", "Flow Cytometry Summary"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Interpretation / Morphologic Diagnosis", aliases: ["Morphologic Diagnosis", "Impression", "Conclusion"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Recommendations / Pending Studies", aliases: ["Recommendations", "Pending Studies", "Advice", "Advised"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Limitations / Notes", aliases: ["Limitations", "Note"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureBoneMarrowAspirationCytologyTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["BoneMarrowAspiration&Cytology", "Bone Marrow Aspiration & Cytology"],
    createName: "Bone Marrow Aspiration & Cytology",
    createCode: "BONEMARROWASPCYTOLOGY001",
    category: "Haematology",
    sampleType: "Bone Marrow Aspirate",
    turnaroundHours: 24,
    parameters: [
      { name: "Specimen / Aspirate Site", aliases: ["Specimen", "Aspirate Site"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Collection Date / Time", aliases: ["Collection Date and Time", "Collection Time"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Clinical Details / Indication", aliases: ["Clinical History", "Clinical Details", "Indication"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Aspiration Procedure / Material Received", aliases: ["Procedure / Material Received", "Aspiration Procedure", "Material Received"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Aspirate Quality / Adequacy", aliases: ["Aspirate Adequacy", "Gross Description", "Adequacy"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Peripheral Blood Counts", aliases: ["Blood Counts", "CBC Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Peripheral Blood Smear", aliases: ["Peripheral Smear", "Blood Smear Description"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Marrow Particles / Cellularity", aliases: ["Particles / Cellularity", "Cellularity"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Total Nucleated Cells Counted", aliases: ["Total Cells Counted", "Cells Counted"], unit: "cells", normalRange: "", entryMode: "manual" },
      { name: "Nucleated Differential / Myelogram", aliases: ["Differential Count / Myelogram", "Myelogram", "Differential Count"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Myeloid : Erythroid Ratio", aliases: ["M:E Ratio", "Myeloid Erythroid Ratio"], unit: "", normalRange: "Laboratory-validated / age-specific", entryMode: "manual" },
      { name: "Blasts (%)", aliases: ["Blast Percentage", "Blasts"], unit: "%", normalRange: "Laboratory-validated / classification-specific", entryMode: "manual" },
      { name: "Erythropoiesis", aliases: ["Erythroid Series"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Granulopoiesis / Myelopoiesis", aliases: ["Granulopoiesis", "Myelopoiesis", "Myeloid Series"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Megakaryocytes", aliases: ["Megakaryopoiesis"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Lymphocytes", aliases: [], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Plasma Cells", aliases: [], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Other / Abnormal Cells or Infiltrates", aliases: ["Abnormal Cells", "Other Cells", "Infiltrates"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Detailed Morphologic Description", aliases: ["Morphologic Description", "Microscopic Description", "Microscopy"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Iron Stain / Stores", aliases: ["Iron Stain", "Iron Stores"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Sideroblasts / Ring Sideroblasts", aliases: ["Ring Sideroblasts", "Sideroblasts"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Cytochemistry / Special Stains", aliases: ["Cytochemistry", "Special Stains"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Flow Cytometry", aliases: ["Flow Cytometry Summary", "Immunophenotyping"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Cytogenetics / FISH", aliases: ["Cytogenetics", "FISH"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Molecular Studies", aliases: ["Molecular Testing", "Molecular Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Trephine Biopsy Correlation", aliases: ["Bone Marrow Biopsy Correlation", "Biopsy Correlation"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Interpretation / Morphologic Diagnosis", aliases: ["Morphologic Diagnosis", "Impression", "Conclusion"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Integrated Diagnosis / Report Status", aliases: ["Integrated Diagnosis", "Report Status", "Final Diagnosis"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Recommendations / Pending Studies", aliases: ["Recommendations", "Pending Studies", "Advice", "Advised"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Limitations / Notes", aliases: ["Limitations", "Note"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureHba1cTestConfiguration() {
  let hba1cTests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (LOWER(?), LOWER(?), LOWER(?), LOWER(?), LOWER(?))
     ORDER BY id ASC`,
    [
      "HbA1c",
      "HbA1c (Glycosylated Hemoglobin)",
      "HbA1c (Glycosylated Haemoglobin)",
      "Glycated Haemoglobin (HbA1c)",
      "Glycated Hemoglobin (HbA1c)",
    ]
  );

  if (!hba1cTests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["HbA1c (Glycosylated Hemoglobin)", "HBA1C001", "Biochemistry", "Blood", 24, buildNow()]
    );
    hba1cTests = [{ id: created.id }];
  }

  for (const hba1cTest of hba1cTests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["Blood", 24, hba1cTest.id]
    );

    const parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) IN (LOWER(?), LOWER(?), LOWER(?), LOWER(?), LOWER(?))
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [
        hba1cTest.id,
        "Glycosylated Hemoglobin, HbA1c",
        "Glycosylated Haemoglobin, HbA1c",
        "Glycated Hemoglobin, HbA1c",
        "HbA1c",
        "Result",
      ]
    ) || await get(
      "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
      [hba1cTest.id]
    );

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
         WHERE id = ?`,
        ["Glycosylated Hemoglobin, HbA1c", "%", "< 5.70", parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [hba1cTest.id, "Glycosylated Hemoglobin, HbA1c", "%", "< 5.70"]
    );
  }
}

async function ensureSingleParameterTestConfiguration({
  names,
  createName,
  createCode,
  category,
  sampleType,
  turnaroundHours,
  parameterName,
  parameterAliases = [],
  unit,
  normalRange,
}) {
  const placeholders = names.map(() => "LOWER(?)").join(", ");
  let tests = await all(
    `SELECT id FROM tests WHERE LOWER(name) IN (${placeholders}) ORDER BY id ASC`,
    names
  );

  // A prior startup can create the test before it reaches this configuration
  // step. Reuse that record by its unique code as well, so database startup is
  // safe to rerun after an interrupted initialization.
  if (!tests.length && String(createCode || "").trim()) {
    tests = await all(
      "SELECT id FROM tests WHERE UPPER(COALESCE(code, '')) = UPPER(?) ORDER BY id ASC",
      [String(createCode).trim()]
    );
  }

  if (!tests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      [createName, createCode, category, sampleType, turnaroundHours, buildNow()]
    );
    tests = [{ id: created.id }];
  }

  for (const test of tests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      [sampleType, turnaroundHours, test.id]
    );

    const parameterNames = [parameterName, ...parameterAliases, "Result"];
    const parameterPlaceholders = parameterNames.map(() => "LOWER(?)").join(", ");
    const parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) IN (${parameterPlaceholders})
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [test.id, ...parameterNames]
    ) || await get(
      "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
      [test.id]
    );

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
         WHERE id = ?`,
        [parameterName, unit, normalRange, parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [test.id, parameterName, unit, normalRange]
    );
  }
}

async function ensureReportTableTestConfiguration({
  names,
  createName,
  createCode,
  category,
  sampleType,
  turnaroundHours,
  parameters,
}) {
  const placeholders = names.map(() => "LOWER(?)").join(", ");
  let tests = await all(
    `SELECT id FROM tests WHERE LOWER(name) IN (${placeholders}) ORDER BY id ASC`,
    names
  );

  // See the matching safeguard in ensureSingleParameterTestConfiguration.
  // Test codes are unique, so they are the reliable fallback for a partially
  // completed or repeated database initialization.
  if (!tests.length && String(createCode || "").trim()) {
    tests = await all(
      "SELECT id FROM tests WHERE UPPER(COALESCE(code, '')) = UPPER(?) ORDER BY id ASC",
      [String(createCode).trim()]
    );
  }

  if (!tests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      [createName, createCode, category, sampleType, turnaroundHours, buildNow()]
    );
    tests = [{ id: created.id }];
  }

  for (const test of tests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      [sampleType, turnaroundHours, test.id]
    );

    for (const [index, definition] of parameters.entries()) {
      const parameterNames = [definition.name, ...(definition.aliases || [])];
      if (index === 0) parameterNames.push("Result");
      const parameterPlaceholders = parameterNames.map(() => "LOWER(?)").join(", ");
      const parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) IN (${parameterPlaceholders})
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [test.id, ...parameterNames]
      );

      if (parameter) {
        const entryMode = definition.entryMode === "calculated" ? "calculated" : "manual";
        const formula = entryMode === "calculated" ? (definition.formula || null) : null;
        const precision = Number.isInteger(definition.precision) ? definition.precision : null;
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?, display_order = ?
           WHERE id = ?`,
          [definition.name, definition.unit || "", definition.normalRange || "", entryMode, formula, precision, index + 1, parameter.id]
        );
      } else {
        const entryMode = definition.entryMode === "calculated" ? "calculated" : "manual";
        const formula = entryMode === "calculated" ? (definition.formula || null) : null;
        const precision = Number.isInteger(definition.precision) ? definition.precision : null;
        await run(
          `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [test.id, definition.name, definition.unit || "", definition.normalRange || "", entryMode, formula, precision, index + 1]
        );
      }
    }
  }
}

async function ensureReferencedReportTestConfigurations() {
  await ensureReportTableTestConfiguration({
    names: ["Beta 2 Glycoprotein I Panel", "Beta-2 Glycoprotein I Panel", "Beta-2 Glycoprotein I (B2GPI) Antibody"],
    createName: "Beta 2 Glycoprotein I Panel",
    createCode: "PF054",
    category: "Immunology",
    sampleType: "Serum (2 ml)",
    turnaroundHours: 24,
    parameters: [
      { name: "Beta 2 Glycoprotein IgG", aliases: ["Beta-2 Glycoprotein IgG", "B2GPI IgG"], unit: "SGU", normalRange: "< 20.00", entryMode: "manual" },
      { name: "Beta 2 Glycoprotein IgM", aliases: ["Beta-2 Glycoprotein IgM", "B2GPI IgM"], unit: "SMU", normalRange: "< 20.00", entryMode: "manual" },
      { name: "Beta 2 Glycoprotein IgA", aliases: ["Beta-2 Glycoprotein IgA", "B2GPI IgA"], unit: "SAU", normalRange: "< 20.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Toxoplasma Antibodies Panel", "Toxoplasma Antibody Panel", "Toxoplasma IgG IgM"],
    createName: "Toxoplasma Antibodies Panel",
    createCode: "TOXO001",
    category: "Immunology",
    sampleType: "Serum (2 ml)",
    turnaroundHours: 1,
    parameters: [
      { name: "Toxoplasma IgG", aliases: ["Toxo IgG"], unit: "IU/mL", normalRange: "< 1.60", entryMode: "manual" },
      { name: "Toxoplasma IgM", aliases: ["Toxo IgM"], unit: "Index", normalRange: "< 0.50", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Rheumatoid Factor, RA", "Rheumatoid Factor (RA)", "Rheumatoid Factor", "RF"],
    createName: "Rheumatoid Factor, RA",
    createCode: "RF001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Rheumatoid Factor, RA, Serum", aliases: ["Rheumatoid Factor", "RF"], unit: "IU/mL", normalRange: "0 - 18.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Antistreptolysin O, ASO Titer", "Antistreptolysin O (ASO) Titer", "ASO Titer", "ASO"],
    createName: "Antistreptolysin O, ASO Titer",
    createCode: "ASO001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Antistreptolysin O, ASO Titer, Serum", aliases: ["Antistreptolysin O", "ASO Titer", "ASO"], unit: "IU/mL", normalRange: "0 - 200.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["High-Sensitivity C-Reactive Protein (hs-CRP)", "High Sensitivity C-Reactive Protein (hs-CRP)", "hs-CRP", "hsCRP"],
    createName: "High-Sensitivity C-Reactive Protein (hs-CRP)",
    createCode: "PF053",
    category: "Immunology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 24,
    parameters: [
      { name: "hsCRP", aliases: ["hs-CRP", "High Sensitivity C-Reactive Protein"], unit: "mg/L", normalRange: "< 1.00", entryMode: "manual" },
    ],
  });
}

async function ensureAdditionalClinicalPathologyReportTestConfigurations() {
  await ensureReportTableTestConfiguration({
    names: ["Semen Analysis - Seminogram", "Semen Analysis", "Seminogram"],
    createName: "Semen Analysis - Seminogram",
    createCode: "SEMEN001",
    category: "Clinical Pathology",
    sampleType: "Semen",
    turnaroundHours: 1,
    parameters: [
      { name: "Time of Specimen", unit: "", normalRange: "", entryMode: "manual" },
      { name: "Time of Examination", unit: "", normalRange: "", entryMode: "manual" },
      { name: "Duration of Abstinence", unit: "days", normalRange: "2 - 7", entryMode: "manual" },
      { name: "Liquefaction at 37 °C", aliases: ["Liquefaction at 37 C"], unit: "minutes", normalRange: "30 - 60", entryMode: "manual" },
      { name: "Volume", unit: "mL", normalRange: "> 1.5", entryMode: "manual" },
      { name: "Appearance", unit: "", normalRange: "", entryMode: "manual" },
      { name: "Colour", aliases: ["Color"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Viscosity", unit: "", normalRange: "", entryMode: "manual" },
      { name: "pH", unit: "", normalRange: "", entryMode: "manual" },
      { name: "Total Sperm Concentration", unit: "million/mL", normalRange: "60 - 120", entryMode: "manual" },
      { name: "Percentage Motility", unit: "%", normalRange: "> 50", entryMode: "manual" },
      { name: "Grade A", unit: "%", normalRange: "Fast progressive", entryMode: "manual" },
      { name: "Grade B", unit: "%", normalRange: "Slow progressive", entryMode: "manual" },
      { name: "Grade C", unit: "%", normalRange: "Immotile", entryMode: "manual" },
      { name: "Vitality", unit: "%", normalRange: "> 58 %", entryMode: "manual" },
      { name: "Agglutination", unit: "", normalRange: "Negative", entryMode: "manual" },
      { name: "Pus Cells", unit: "/hpf", normalRange: "Nil", entryMode: "manual" },
      { name: "Red Blood Cells", unit: "/hpf", normalRange: "Nil", entryMode: "manual" },
      { name: "Epithelial Cells", unit: "/hpf", normalRange: "Nil", entryMode: "manual" },
      { name: "Normal Morphology", unit: "%", normalRange: "70 - 75", entryMode: "manual" },
      { name: "Abnormal Morphology", unit: "%", normalRange: "25 - 30", entryMode: "manual" },
      { name: "a. Head Defects", aliases: ["Head Defects"], unit: "%", normalRange: "10 - 15", entryMode: "manual" },
      { name: "b. Neck & Mid Piece", aliases: ["Neck & Mid Piece", "Neck & mid piece"], unit: "%", normalRange: "5 - 10", entryMode: "manual" },
      { name: "c. Tail Defects", aliases: ["Tail Defects"], unit: "%", normalRange: "10 - 15", entryMode: "manual" },
      { name: "Semen Fructose, Qualitative", aliases: ["Semen Fructose"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Urine Cotinine", "Cotinine, Urine", "Cotinine Urine"],
    createName: "Urine Cotinine",
    createCode: "PF056",
    category: "Clinical Pathology",
    sampleType: "Urine",
    turnaroundHours: 24,
    parameters: [
      { name: "Cotinine, Urine", aliases: ["Urine Cotinine", "Cotinine"], unit: "ng/mL", normalRange: "Smokers 300.00 - 1300.00; Non-smoker <= 10.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: [
      "Alcohol (urine)",
      "Alcohol, Urine",
      "Urine Alcohol",
      "Ethanol, Urine",
      "Ethyl Alcohol, Urine",
    ],
    createName: "Ethanol (Alcohol), Urine",
    createCode: "UETHANOL001",
    category: "Toxicology",
    sampleType: "Random Urine",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Ethanol (Alcohol), Urine",
        aliases: ["Alcohol, Urine", "Urine Alcohol", "Ethanol, Urine", "Ethyl Alcohol, Urine"],
        unit: "mg/dL",
        normalRange: "Not detected (cutoff: 10 mg/dL)",
        entryMode: "manual",
      },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Urine Glucose", "Glucose, Urine"],
    createName: "Urine Glucose",
    createCode: "PF055",
    category: "Clinical Pathology",
    sampleType: "Urine",
    turnaroundHours: 8,
    parameters: [
      { name: "Glucose, Urine", aliases: ["Urine Glucose", "Glucose"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Porphyrins", "Blood Porphyrins"],
    createName: "Porphyrins",
    createCode: "PORPHY001",
    category: "Biochemistry",
    sampleType: "Blood (3 ml)",
    turnaroundHours: 4,
    parameters: [
      { name: "Total Porphyrin", unit: "mcg/dL", normalRange: "0 - 1.0", entryMode: "manual" },
      { name: "Coproporphyrin", unit: "mcg/dL", normalRange: "< 2.0", entryMode: "manual" },
      { name: "Protoporphyrin (PROTO)", aliases: ["Protoporphyrin", "PROTO"], unit: "mcg/dL", normalRange: "16.0 - 60.0", entryMode: "manual" },
      { name: "Uroporphyrin", unit: "mcg/dL", normalRange: "< 2.0", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Occult Blood Stool Examination", "Stool Examination, Occult Blood", "Occult Blood, Stool", "Occult Blood"],
    createName: "Occult Blood Stool Examination",
    createCode: "OCCULT001",
    category: "Clinical Pathology",
    sampleType: "Stool",
    turnaroundHours: 24,
    parameters: [
      { name: "Stool Examination, Occult Blood", aliases: ["Occult Blood, Stool", "Occult Blood"], unit: "", normalRange: "Absent", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Cerebrospinal Fluid (CSF) Analysis", "CSF Analysis", "Cerebrospinal Fluid Analysis"],
    createName: "Cerebrospinal Fluid (CSF) Analysis",
    createCode: "CSF001",
    category: "Clinical Pathology",
    sampleType: "CSF",
    turnaroundHours: 4,
    parameters: [
      { name: "Volume", unit: "ml", normalRange: "", entryMode: "manual" },
      { name: "Colour", aliases: ["Color"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Turbidity", unit: "", normalRange: "", entryMode: "manual" },
      { name: "Coagulum", unit: "", normalRange: "", entryMode: "manual" },
      { name: "Blood", unit: "", normalRange: "", entryMode: "manual" },
      { name: "Deposits", unit: "", normalRange: "", entryMode: "manual" },
      { name: "Glucose", unit: "mg/dL", normalRange: "40.00 - 70.00", entryMode: "manual" },
      { name: "Chloride", unit: "mEq/L", normalRange: "101.00 - 109.00", entryMode: "manual" },
      { name: "Total Protein", unit: "mg/dL", normalRange: "15.00 - 45.00", entryMode: "manual" },
      { name: "Cell Count", aliases: ["Cell count"], unit: "/mm3", normalRange: "< 4.00", entryMode: "manual" },
      { name: "Neutrophils", unit: "%", normalRange: "0.00 - 3.00", entryMode: "manual" },
      { name: "Lymphocytes", unit: "%", normalRange: "40.00 - 80.00", entryMode: "manual" },
      { name: "Eosinophils", unit: "%", normalRange: "0.00 - 1.00", entryMode: "manual" },
      { name: "Monocytes", unit: "%", normalRange: "0.00 - 2.00", entryMode: "manual" },
      { name: "Basophils", unit: "%", normalRange: "0.00", entryMode: "manual" },
      { name: "Degenerated Cells", aliases: ["Degenerated cells"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Atypical Cells", aliases: ["Atypical cells"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["TSH (Thyroid Stimulating Hormone)", "Thyroid Stimulating Hormone (TSH)", "TSH", "TSH, Serum"],
    createName: "TSH (Thyroid Stimulating Hormone)",
    createCode: "TSH001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "TSH, Serum", aliases: ["TSH", "Thyroid Stimulating Hormone"], unit: "mU/L", normalRange: "0.40 - 4.00", entryMode: "manual" },
    ],
  });

  // The imported hormone catalogue uses these FT3/FT4/TSH names.  Give each
  // test its real report fields instead of leaving the import placeholder
  // ("Result", N/A) in place, which otherwise produces an empty report.
  await ensureReportTableTestConfiguration({
    names: ["FT4 (Free Thyroxine)", "FT4", "Free T4", "Free Thyroxine"],
    createName: "FT4 (Free Thyroxine)",
    createCode: "FT4001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "FT4, Serum", aliases: ["FT4", "Free T4", "Free Thyroxine", "Result"], unit: "ng/dL", normalRange: "0.90 - 1.70", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["FT3 (Free Tri-iodothyronine)", "FT3", "Free T3", "Free Tri-iodothyronine"],
    createName: "FT3 (Free Tri-iodothyronine)",
    createCode: "FT3001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "FT3, Serum", aliases: ["FT3", "Free T3", "Free Tri-iodothyronine", "Result"], unit: "pg/mL", normalRange: "2.00 - 4.40", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["FT3 & TSH", "FT3 and TSH"],
    createName: "FT3 & TSH",
    createCode: "FT3TSH001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "FT3, Serum", aliases: ["FT3", "Free T3", "Free Tri-iodothyronine", "Result"], unit: "pg/mL", normalRange: "2.00 - 4.40", entryMode: "manual" },
      { name: "TSH, Serum", aliases: ["TSH", "Thyroid Stimulating Hormone"], unit: "mU/L", normalRange: "0.40 - 4.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["FT4 & TSH", "FT4 and TSH"],
    createName: "FT4 & TSH",
    createCode: "FT4TSH001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "FT4, Serum", aliases: ["FT4", "Free T4", "Free Thyroxine", "Result"], unit: "ng/dL", normalRange: "0.90 - 1.70", entryMode: "manual" },
      { name: "TSH, Serum", aliases: ["TSH", "Thyroid Stimulating Hormone"], unit: "mU/L", normalRange: "0.40 - 4.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["FT3, FT4 & TSH", "FT3, FT4 and TSH"],
    createName: "FT3, FT4 & TSH",
    createCode: "FT3FT4TSH001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "FT3, Serum", aliases: ["FT3", "Free T3", "Free Tri-iodothyronine", "Result"], unit: "pg/mL", normalRange: "2.00 - 4.40", entryMode: "manual" },
      { name: "FT4, Serum", aliases: ["FT4", "Free T4", "Free Thyroxine"], unit: "ng/dL", normalRange: "0.90 - 1.70", entryMode: "manual" },
      { name: "TSH, Serum", aliases: ["TSH", "Thyroid Stimulating Hormone"], unit: "mU/L", normalRange: "0.40 - 4.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Thyroid Profile", "Thyroid Function Test", "Thyroid Function Profile"],
    createName: "Thyroid Profile",
    createCode: "THYPRO001",
    category: "Endocrinology",
    sampleType: "Serum (2 ml)",
    turnaroundHours: 24,
    parameters: [
      { name: "T3, Total", aliases: ["T3 Total", "Total T3", "Triiodothyronine (T3)"], unit: "ng/dL", normalRange: "80.00 - 200.00", entryMode: "manual" },
      { name: "T4, Total", aliases: ["T4 Total", "Total T4", "Thyroxine (T4)"], unit: "mcg/dL", normalRange: "4.50 - 12.50", entryMode: "manual" },
      { name: "TSH", aliases: ["TSH, Serum", "Thyroid Stimulating Hormone"], unit: "mU/L", normalRange: "0.40 - 4.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Thyroid Antibody Profile", "Thyroid Antibodies", "Thyroid Antibodies Panel"],
    createName: "Thyroid Antibody Profile",
    createCode: "PF059",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Anti - Tg, Serum", aliases: ["Anti Tg, Serum", "Anti Thyroglobulin Antibody", "Anti Tg (Anti Thyroglobulin)"], unit: "U/mL", normalRange: "< 60.00", entryMode: "manual" },
      { name: "Anti TPO, Serum", aliases: ["Anti Thyroid Peroxidase Antibody", "Anti TPO (Anti Thyroid Peroxidase)"], unit: "U/mL", normalRange: "< 60.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Triiodothyronine (T3), Total", "Triiodothyronine (T3) Total", "T3, Total"],
    createName: "Triiodothyronine (T3), Total",
    createCode: "T3TOTAL001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "T3, Total, Serum", aliases: ["T3, Total", "T3 Total", "Total T3", "Triiodothyronine (T3)"], unit: "ng/dL", normalRange: "80.00 - 200.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Testosterone, Total", "Total Testosterone", "Testosterone"],
    createName: "Testosterone, Total",
    createCode: "TESTO001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Testosterone, Total", aliases: ["Total Testosterone", "Testosterone"], unit: "ng/dL", normalRange: "300.00 - 1000.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Progesterone", "Progesterone, Serum"],
    createName: "Progesterone",
    createCode: "PROG001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Progesterone, Serum", aliases: ["Progesterone"], unit: "ng/mL", normalRange: "< 0.20", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Cortisone", "Cortisone, Serum"],
    createName: "Cortisone",
    createCode: "CORTISONE001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Cortisone, Serum", aliases: ["Cortisone"], unit: "nmol/L", normalRange: "16.62 - 74.79", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: [
      "ACTH (AdrenocorticoproticHormone)",
      "ACTH (Adrenocorticoprotic Hormone)",
      "ACTH (Adrenocorticotropic Hormone)",
      "Adrenocorticotropic Hormone (ACTH)",
      "Adrenocorticotropic Hormone",
      "ACTH",
      "ACTH, Plasma",
    ],
    createName: "Adrenocorticotropic Hormone (ACTH)",
    createCode: "ACTH001",
    category: "Endocrinology",
    sampleType: "EDTA Plasma",
    turnaroundHours: 24,
    parameters: [
      { name: "ACTH, Plasma", aliases: ["ACTH", "Adrenocorticotropic Hormone", "Corticotropin", "Result"], unit: "pg/mL", normalRange: "7.2 - 63.0", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: [
      "ADA(AdenosineDeaminaseActivity)",
      "ADA (Adenosine Deaminase Activity)",
      "Adenosine Deaminase Activity",
      "Adenosine Deaminase",
      "ADA",
    ],
    createName: "Adenosine Deaminase (ADA) Activity",
    createCode: "ADA001",
    category: "Biochemistry",
    sampleType: "Serum / Body Fluid",
    turnaroundHours: 24,
    parameters: [
      { name: "ADA Activity", aliases: ["Adenosine Deaminase Activity", "Adenosine Deaminase", "ADA", "Result"], unit: "U/L", normalRange: "Specimen-dependent", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["HCG, Beta, Total, Pregnancy", "HCG, Beta, Total", "Beta HCG, Total", "Beta hCG Total"],
    createName: "HCG, Beta, Total, Pregnancy",
    createCode: "BETAHCG001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "HCG, Beta, Total, Serum", aliases: ["HCG, Beta, Total", "Beta HCG, Total", "Beta hCG Total"], unit: "mIU/mL", normalRange: "< 5.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Prolactin (PRL)", "Prolactin", "Prolactin, Serum"],
    createName: "Prolactin (PRL)",
    createCode: "PRL001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Prolactin, Serum", aliases: ["Prolactin (PRL)", "Prolactin", "PRL"], unit: "ng/mL", normalRange: "2.10 - 17.70", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Dehydroepiandrosterone (DHEA)", "Dehydroepiandrosterone", "DHEA", "DHEA, Serum"],
    createName: "Dehydroepiandrosterone (DHEA)",
    createCode: "DHEA001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "DHEA, Serum", aliases: ["Dehydroepiandrosterone (DHEA)", "Dehydroepiandrosterone", "DHEA"], unit: "ng/mL", normalRange: "0.52 - 5.18", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Estradiol (E2)", "Estradiol", "Estradiol, Serum"],
    createName: "Estradiol (E2)",
    createCode: "E2001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Estradiol (E2), Serum", aliases: ["Estradiol (E2)", "Estradiol, Serum", "Estradiol", "E2"], unit: "pg/mL", normalRange: "< 39.80", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Luteinizing Hormone (LH)", "Luteinising Hormone (LH)", "Luteinizing Hormone", "Luteinising Hormone", "LH"],
    createName: "Luteinizing Hormone (LH)",
    createCode: "PF060",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Luteinising Hormone (LH), Serum", aliases: ["Luteinizing Hormone (LH), Serum", "Luteinising Hormone (LH)", "Luteinizing Hormone (LH)", "LH"], unit: "mIU/mL", normalRange: "1.50 - 9.30", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Follicle Stimulating Hormone (FSH)", "Follicle-Stimulating Hormone (FSH)", "FSH"],
    createName: "Follicle Stimulating Hormone (FSH)",
    createCode: "FSH001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Follicle Stimulating Hormone (FSH), Serum", aliases: ["Follicle-Stimulating Hormone (FSH), Serum", "Follicle Stimulating Hormone (FSH)", "Follicle-Stimulating Hormone (FSH)", "FSH"], unit: "mIU/mL", normalRange: "1.40 - 18.10", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Thyroxine (T4), Total", "Thyroxine (T4) Total", "T4, Total", "T4 Total"],
    createName: "Thyroxine (T4), Total",
    createCode: "T4TOTAL001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "T4, Total, Serum", aliases: ["T4, Total", "T4 Total", "Total T4", "Thyroxine (T4), Total"], unit: "mcg/dL", normalRange: "4.50 - 12.50", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Calcitonin", "Calcitonin, Serum", "Calsitonin"],
    createName: "Calcitonin",
    createCode: "CALCITONIN001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Calcitonin, Serum", aliases: ["Calcitonin"], unit: "pg/mL", normalRange: "0.00 - 10.00", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Inhibin A", "Inhibin A, Reproductive Marker", "Inhibin A, Serum"],
    createName: "Inhibin A",
    createCode: "PF062",
    category: "Endocrinology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 24,
    parameters: [
      { name: "Inhibin A, Reproductive Marker", aliases: ["Inhibin A", "Inhibin A, Serum"], unit: "pg/mL", normalRange: "", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Inhibin B", "Inhibin B, Serum"],
    createName: "Inhibin B",
    createCode: "PF063",
    category: "Endocrinology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 48,
    parameters: [
      { name: "Inhibin B", aliases: ["Inhibin B, Serum"], unit: "pg/mL", normalRange: "151.70 - 173.90", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["PAPP-A", "PAPP-A, Serum", "Pregnancy Associated Plasma Protein-A"],
    createName: "PAPP-A",
    createCode: "PF061",
    category: "Endocrinology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 24,
    parameters: [
      { name: "Weeks of Gestation", aliases: ["Gestation Weeks", "Pregnancy Weeks"], unit: "weeks", normalRange: "", entryMode: "manual" },
      { name: "PAPP-A", aliases: ["PAPP-A, Serum", "Pregnancy Associated Plasma Protein-A"], unit: "mIU/mL", normalRange: "", entryMode: "manual" },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: ["Dehydroepiandrosterone Sulphate (DHEAS)", "Dehydroepiandrosterone Sulfate (DHEAS)", "DHEAS", "DHEAS, Serum"],
    createName: "Dehydroepiandrosterone Sulphate (DHEAS)",
    createCode: "DHEAS001",
    category: "Endocrinology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "DHEAS, Serum", aliases: ["DHEAS", "Dehydroepiandrosterone Sulphate (DHEAS)", "Dehydroepiandrosterone Sulfate (DHEAS)"], unit: "µg/dL", normalRange: "167.90 - 591.90", entryMode: "manual" },
    ],
  });

  const histopathologyParameters = [
    { name: "Clinical Data", aliases: ["Clinical History"], unit: "", normalRange: "", entryMode: "manual" },
    { name: "Specimen", unit: "", normalRange: "", entryMode: "manual" },
    { name: "Diagnosis", aliases: ["Final Diagnosis"], unit: "", normalRange: "", entryMode: "manual" },
    { name: "Note", aliases: ["Comment"], unit: "", normalRange: "", entryMode: "manual" },
    { name: "Gross Description", unit: "", normalRange: "", entryMode: "manual" },
    { name: "Microscopic Description", unit: "", normalRange: "", entryMode: "manual" },
  ];

  await ensureReportTableTestConfiguration({
    names: ["Prostate Biopsy", "Histopathology Prostate Biopsy"],
    createName: "Prostate Biopsy",
    createCode: "PF057",
    category: "Histopathology",
    sampleType: "Tissue",
    turnaroundHours: 72,
    parameters: histopathologyParameters,
  });

  await ensureReportTableTestConfiguration({
    names: ["Liver Biopsy", "Histopathology Liver Biopsy"],
    createName: "Liver Biopsy",
    createCode: "PF058",
    category: "Histopathology",
    sampleType: "Tissue",
    turnaroundHours: 72,
    parameters: histopathologyParameters,
  });

  await ensureReportTableTestConfiguration({
    names: ["Histopathology Skin Biopsy", "Skin Biopsy"],
    createName: "Histopathology Skin Biopsy",
    createCode: "SKINBIO001",
    category: "Histopathology",
    sampleType: "Tissue",
    turnaroundHours: 72,
    parameters: histopathologyParameters,
  });

  await ensureReportTableTestConfiguration({
    names: ["Histopathology Colonoscopy with Polypectomy Biopsy", "Colonoscopy with Polypectomy Biopsy"],
    createName: "Histopathology Colonoscopy with Polypectomy Biopsy",
    createCode: "COLONBIO001",
    category: "Histopathology",
    sampleType: "Tissue",
    turnaroundHours: 72,
    parameters: histopathologyParameters,
  });

  const fnacParameters = [
    { name: "Specimen", unit: "", normalRange: "", entryMode: "manual" },
    { name: "Clinical History", aliases: ["Clinical Data"], unit: "", normalRange: "", entryMode: "manual" },
    { name: "Gross", aliases: ["Gross Description"], unit: "", normalRange: "", entryMode: "manual" },
    { name: "Microscopic", aliases: ["Microscopic Description"], unit: "", normalRange: "", entryMode: "manual" },
    { name: "Impression", unit: "", normalRange: "", entryMode: "manual" },
    { name: "Advised", aliases: ["Advice"], unit: "", normalRange: "", entryMode: "manual" },
    { name: "Note", unit: "", normalRange: "", entryMode: "manual" },
    { name: "Comments", aliases: ["Comment"], unit: "", normalRange: "", entryMode: "manual" },
  ];

  await ensureReportTableTestConfiguration({
    names: [
      "Fine Needle Aspiration Cytology (FNAC)",
      "Fine Needle Aspiration Cytology",
      "FNAC Breast",
      "FNAC Cervical",
      "FNAC Deep Origin",
      "FNAC Forehead",
      "FNAC Liver",
      "FNAC Mandible",
      "FNAC Neck",
      "FNAC Pancreas",
      "FNAC Smear for Reporting",
      "FNAC Subcutaneous Swelling",
      "FNAC Subcutaneus Swelling",
      "FNAC Submandibular",
      "FNAC Supraclavicular Lymph",
      "FNAC Thyroid Gland",
    ],
    createName: "Fine Needle Aspiration Cytology (FNAC)",
    createCode: "FNAC001",
    category: "Cytology",
    sampleType: "FNAC / Aspiration",
    turnaroundHours: 24,
    parameters: fnacParameters,
  });

  await ensureReportTableTestConfiguration({
    names: ["PAP Smear", "Pap Smear Examination", "Cytology, Pap Smear Examination"],
    createName: "PAP Smear",
    createCode: "PAPSMEAR001",
    category: "Cytology",
    sampleType: "ThinPrep",
    turnaroundHours: 24,
    parameters: [
      { name: "Specimen", unit: "", normalRange: "", entryMode: "manual" },
      { name: "Pap Diagnosis", aliases: ["Diagnosis"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "High Risk HPV Result", aliases: ["High Risk HPV"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Chlamydia Trachomatis Results", aliases: ["Chlamydia Trachomatis"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Neisseria Gonorrhoeae Results", aliases: ["Neisseria Gonorrhoeae"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Trichomonas Vaginalis Results", aliases: ["Trichomonas Vaginalis"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Specimen Adequacy", unit: "", normalRange: "", entryMode: "manual" },
      { name: "Additional Cytologic Findings", aliases: ["Cytologic Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureVitaminDTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["25-OH Vitamin D", "Vitamin D Total - 25 OH", "Vitamin D, 25 - Hydroxy"],
    createName: "Vitamin D, 25 - Hydroxy",
    createCode: "VITD25OH",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Vitamin D, 25 - Hydroxy, Serum",
    parameterAliases: ["25-OH Vitamin D", "Vitamin D Total - 25 OH"],
    unit: "nmol/L",
    normalRange: "75.00 - 250.00",
  });
}

async function ensureVitaminCTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Vitamin C", "Vitamin C (Ascorbic Acid)"],
    createName: "Vitamin C",
    createCode: "VITC",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Vitamin C, Serum",
    parameterAliases: ["Vitamin C", "Ascorbic Acid"],
    unit: "mg/dL",
    normalRange: "0.40 - 2.00",
  });
}

async function ensureVitaminB12TestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Vitamin B12", "Serum Vitamin B12 Estimation", "Vitamin B12 (Cyanocobalamin)"],
    createName: "Vitamin B12",
    createCode: "VITB12",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Vitamin B12, Serum",
    parameterAliases: ["Vitamin B12", "Serum Vitamin B12"],
    unit: "pg/mL",
    normalRange: "200.00 - 900.00",
  });
}

async function ensureRandomBloodSugarTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Random Blood Sugar (RBS)", "Random Blood Sugar", "RBS"],
    createName: "Random Blood Sugar (RBS)",
    createCode: "RBS",
    category: "Biochemistry",
    sampleType: "Plasma",
    turnaroundHours: 4,
    parameterName: "Glucose, Random, Plasma",
    parameterAliases: ["Random Glucose", "Glucose"],
    unit: "mg/dL",
    normalRange: "70.00 - 140.00",
  });
}

async function ensureFastingBloodSugarTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Fasting Blood Sugar", "Fasting Blood Sugar (FBS)", "FBS"],
    createName: "Fasting Blood Sugar",
    createCode: "FBS",
    category: "Biochemistry",
    sampleType: "Plasma",
    turnaroundHours: 4,
    parameterName: "Glucose, Fasting, Plasma",
    parameterAliases: ["Fasting Glucose", "Glucose"],
    unit: "mg/dL",
    normalRange: "70.00 - 100.00",
  });
}

async function ensurePairedBiochemistryTests(db = { all, get, run, transaction }) {
  const pairs = [
    { name: 'Amylase & Lipase', code: 'AMYLASE_LIPASE', aliases: ['amylaselipase', 'amylaseandlipase', 'lipaseamylase', 'lipaseandamylase'] },
    { name: 'Urea & Creatinine', code: 'UREA_CREATININE', aliases: ['ureacreatinine', 'ureaandcreatinine', 'creatinineurea', 'creatinineandurea'] },
  ];
  const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const existing = await db.all('SELECT id, name, code FROM tests');
  for (const pair of pairs) {
    // Existing tests, including lab-authored formats and prices, are untouched.
    if (existing.some(test => pair.aliases.includes(normalize(test.name)) || normalize(test.code) === normalize(pair.code))) continue;
    await db.transaction(async () => {
      const created = await db.run(
        'INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at) VALUES (?, ?, ?, ?, 0, ?, 1, ?)',
        [pair.name, pair.code, 'Biochemistry', 'Serum', 24, buildNow()],
      );
      for (const [index, field] of getFallbackReportParameters(pair).entries()) {
        await db.run(
          'INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [created.id, field.parameterName, field.unit, field.normalRange, field.entryMode, field.calculationFormula, field.calculationPrecision, index + 1],
        );
      }
    });
  }
}

async function ensureFastingPostPrandialBloodSugarTestConfiguration(db = { all, get, run, transaction }) {
  const names = [
    "FBS & PPBS (Fasting & Postprandial Blood Sugar)",
    "Fasting and Postprandial Blood Sugar",
    "Fasting & Postprandial Blood Sugar",
    "Fasting Postprandial Blood Sugar",
    "Glucose Fasting & PP",
    "FBS & PPBS",
  ];
  const placeholders = names.map(() => "LOWER(?)").join(", ");
  let test = await db.get(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (${placeholders}) OR UPPER(COALESCE(code, '')) = 'FBS_PPBS'
     ORDER BY id ASC LIMIT 1`,
    names,
  );

  if (!test) {
    const created = await db.run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["FBS & PPBS (Fasting & Postprandial Blood Sugar)", "FBS_PPBS", "Biochemistry", "Plasma", 24, buildNow()],
    );
    test = { id: created.id };
  }

  await ensureBlankReportFormatConfiguration(db, {
    names,
    schemaName: "FBS & PPBS (Fasting & Postprandial Blood Sugar)",
    sampleType: "Plasma",
    sampleTypePattern: /^(plasma|serum|blood)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });

  /* A combined FBS/PPBS test may already have been added to a visit before
     this format was introduced.  Those pending visits still need result-entry
     boxes.  It is safe to add the two canonical rows only when the catalogue
     test has no parameters at all; an existing lab-authored schema is left
     untouched. */
  const configuredTests = await db.all(
    `SELECT id, sample_type FROM tests
     WHERE LOWER(name) IN (${placeholders}) OR UPPER(COALESCE(code, '')) = 'FBS_PPBS'`,
    names,
  );
  const fields = getFallbackReportParameters({
    name: "FBS & PPBS (Fasting & Postprandial Blood Sugar)",
    code: "FBS_PPBS",
  });

  for (const configuredTest of configuredTests) {
    const parameters = await db.all(
      "SELECT id FROM test_parameters WHERE test_id = ? LIMIT 1",
      [configuredTest.id],
    );
    if (parameters.length) continue;

    await db.transaction(async () => {
      if (!String(configuredTest.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Plasma", configuredTest.id]);
      }
      for (const [index, field] of fields.entries()) {
        await db.run(
          `INSERT INTO test_parameters
             (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            configuredTest.id,
            field.parameterName,
            field.unit,
            field.normalRange,
            field.entryMode,
            field.calculationFormula,
            field.calculationPrecision,
            index + 1,
          ],
        );
      }
    });
  }
}

async function ensureBTypeNatriureticPeptideTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["B-Type Natriuretic Peptide (BNP)", "BNP", "Brain Natriuretic Peptide"],
    createName: "B-Type Natriuretic Peptide (BNP)",
    createCode: "BNP",
    category: "Biochemistry",
    sampleType: "Plasma (2 ml)",
    turnaroundHours: 1,
    parameterName: "BNP (B-Type Natriuretic Peptide)",
    parameterAliases: ["BNP", "Brain Natriuretic Peptide"],
    unit: "pg/mL",
    normalRange: "< 29.40",
  });
}

async function ensureDigoxinTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Digoxin", "Digoxin (Serum)", "Serum Digoxin"],
    createName: "Digoxin",
    createCode: "DIGOXIN",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Digoxin, Serum",
    parameterAliases: ["Serum Digoxin"],
    unit: "ng/mL",
    normalRange: "0.50 - 2.00",
  });
}

async function ensureCreatineKinaseTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Creatine Kinase (Total CK)", "Creatine Kinase", "Creatine Phosphokinase (CPK)", "CPK (CreatinePhosphokinase)", "Creatine Phosphokinase", "Total CK", "CK"],
    createName: "Creatine Kinase (Total CK)",
    createCode: "CK",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 12,
    parameterName: "CK, Serum",
    parameterAliases: ["Creatine Kinase", "Creatine Phosphokinase", "CPK", "Total CK", "CK"],
    unit: "U/L",
    normalRange: "< 171.00",
  });
}

async function ensureBeta2MicroglobulinTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Beta-2 Microglobulin", "Beta 2 Microglobulin", "B2M"],
    createName: "Beta-2 Microglobulin",
    createCode: "B2M",
    category: "Immunology",
    sampleType: "Serum (2 ml)",
    turnaroundHours: 24,
    parameterName: "Beta 2 Microglobulin",
    parameterAliases: ["Beta-2 Microglobulin", "B2M"],
    unit: "ng/mL",
    normalRange: "609.00 - 2366.00",
  });
}

async function ensureAltSgptTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["SGPT / ALT", "ALT (SGPT)", "Alanine Aminotransferase (ALT) - SGPT", "ALT"],
    createName: "SGPT / ALT",
    createCode: "ALT",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "ALT (SGPT), Serum",
    parameterAliases: ["SGPT / ALT", "ALT (SGPT)", "ALT", "SGPT"],
    unit: "U/L",
    normalRange: "10.00 - 49.00",
  });
}

async function ensureDnphTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["DNPH", "2,4-DNPH", "Dinitrophenylhydrazine"],
    createName: "DNPH",
    createCode: "DNPH",
    category: "Biochemistry",
    sampleType: "Urine",
    turnaroundHours: 24,
    parameterName: "DNPH, Urine",
    parameterAliases: ["DNPH", "Dinitrophenylhydrazine"],
    unit: "",
    normalRange: "",
  });
}

/**
 * Replaces only an unused, blank imported DiabeticProfile placeholder with
 * the entry fields needed by the dedicated report layout.  Existing reports,
 * bundled tests, and any profile that has been configured by a laboratory are
 * intentionally left alone.
 */
async function ensureDiabeticProfileTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('diabeticprofile', 'diabetic profile', 'diabetes profile', 'diabetes mellitus profile', 'diabetes checkup profile')"
  );
  const fields = getFallbackReportParameters({ name: "DiabeticProfile" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const genericNames = new Set(["result", "resultfindings", "comments", "comment", "remarks"]);

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const isGenericPlaceholder = parameters.length <= 2 && parameters.every((parameter) => (
      genericNames.has(normalize(parameter.parameter_name))
      && !String(parameter.unit || "").trim()
      && !String(parameter.normal_range || "").trim()
      && !String(parameter.calculation_formula || "").trim()
      && (!parameter.entry_mode || parameter.entry_mode === "manual")
    ));
    if (parameters.length && !isGenericPlaceholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Blood / Urine", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        const entryMode = field.entryMode === "calculated" ? "calculated" : "manual";
        const formula = entryMode === "calculated" ? (field.calculationFormula || null) : null;
        const precision = Number.isInteger(field.calculationPrecision) ? field.calculationPrecision : null;
        const existing = parameters[index];
        if (existing) {
          await db.run(
            `UPDATE test_parameters
             SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?, display_order = ?
             WHERE id = ?`,
            [field.parameterName, field.unit || "", field.normalRange || "", entryMode, formula, precision, index + 1, existing.id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [test.id, field.parameterName, field.unit || "", field.normalRange || "", entryMode, formula, precision, index + 1]
          );
        }
      }
    });
  }
}

async function ensureExtendedDiabeticProfileTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('diabeticprofile(extended)', 'diabetic profile (extended)', 'diabetes profile (extended)', 'extended diabetic profile')"
  );
  const fields = getFallbackReportParameters({ name: "DiabeticProfile(Extended)" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const genericNames = new Set(["result", "resultfindings", "comments", "comment", "remarks"]);

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const isGenericPlaceholder = parameters.length <= 2 && parameters.every((parameter) => (
      genericNames.has(normalize(parameter.parameter_name))
      && !String(parameter.unit || "").trim()
      && !String(parameter.normal_range || "").trim()
      && !String(parameter.calculation_formula || "").trim()
      && (!parameter.entry_mode || parameter.entry_mode === "manual")
    ));
    if (parameters.length && !isGenericPlaceholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Blood / Urine", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        const entryMode = field.entryMode === "calculated" ? "calculated" : "manual";
        const formula = entryMode === "calculated" ? (field.calculationFormula || null) : null;
        const precision = Number.isInteger(field.calculationPrecision) ? field.calculationPrecision : null;
        const existing = parameters[index];
        if (existing) {
          await db.run(
            `UPDATE test_parameters
             SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?, display_order = ?
             WHERE id = ?`,
            [field.parameterName, field.unit || "", field.normalRange || "", entryMode, formula, precision, index + 1, existing.id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [test.id, field.parameterName, field.unit || "", field.normalRange || "", entryMode, formula, precision, index + 1]
          );
        }
      }
    });
  }
}

async function ensureDiabeticRenalProfileTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('diabeticrenalprofile', 'diabetic renal profile', 'diabetes renal profile', 'diabetic kidney profile')"
  );
  const fields = getFallbackReportParameters({ name: "DiabeticRenalProfile" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const genericNames = new Set(["result", "resultfindings", "comments", "comment", "remarks"]);

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const isGenericPlaceholder = parameters.length <= 2 && parameters.every((parameter) => (
      genericNames.has(normalize(parameter.parameter_name))
      && !String(parameter.unit || "").trim()
      && !String(parameter.normal_range || "").trim()
      && !String(parameter.calculation_formula || "").trim()
      && (!parameter.entry_mode || parameter.entry_mode === "manual")
    ));
    if (parameters.length && !isGenericPlaceholder) continue;

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Blood / Urine", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        const entryMode = field.entryMode === "calculated" ? "calculated" : "manual";
        const formula = entryMode === "calculated" ? (field.calculationFormula || null) : null;
        const precision = Number.isInteger(field.calculationPrecision) ? field.calculationPrecision : null;
        const existing = parameters[index];
        if (existing) {
          await db.run(
            `UPDATE test_parameters
             SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?, display_order = ?
             WHERE id = ?`,
            [field.parameterName, field.unit || "", field.normalRange || "", entryMode, formula, precision, index + 1, existing.id]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [test.id, field.parameterName, field.unit || "", field.normalRange || "", entryMode, formula, precision, index + 1]
          );
        }
      }
    });
  }
}

async function ensureEarSwabGramStainTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('earcuwahgamstain', 'earswabgramstain', 'ear swab gram stain')");
  const fields = getFallbackReportParameters({ name: "EarCuwahGamStain" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const genericNames = new Set(["findings", "impression", "comments", "comment", "remarks", "result", "resultfindings"]);
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all(`SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`, [test.id]);
    const isGenericPlaceholder = parameters.length <= 3 && parameters.every((parameter) => genericNames.has(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !isGenericPlaceholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Ear Swab", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) {
          await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        } else {
          await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
        }
      }
    });
  }
}

async function ensureThroatSwabGramStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["throat swab for gram stain", "throat swab gram stain", "throat gram stain", "gram stain throat swab"],
    schemaName: "Throat Swab for Gram Stain",
    sampleType: "Throat Swab",
    sampleTypePattern: /^(throat|pharyngeal)/i,
    placeholderNames: ["result", "findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureEarSwabAfbStainTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('earswabafbstain', 'ear swab afb stain')");
  const fields = getFallbackReportParameters({ name: "EarSwabAFBStain" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const genericNames = new Set(["findings", "impression", "comments", "comment", "remarks", "result", "resultfindings"]);
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all(`SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`, [test.id]);
    const isGenericPlaceholder = parameters.length <= 3 && parameters.every((parameter) => genericNames.has(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !isGenericPlaceholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Ear Swab", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFshPrlTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('fsh&prl', 'fsh and prl', 'fsh prolactin')");
  const fields = getFallbackReportParameters({ name: "FSH&PRL" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFshLhPrlTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('fsh,lh&prl', 'fsh, lh & prl', 'fsh lh prl')");
  const fields = getFallbackReportParameters({ name: "FSH,LH&PRL" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureLhFshTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["lh & fsh", "lh and fsh", "lh/fsh", "luteinizing hormone & follicle stimulating hormone"],
    schemaName: "LH & FSH",
    sampleType: "Serum",
    placeholderNames: ["result", "result / findings", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureLhPrlTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["lh & prl", "lh and prl", "lh/prl", "luteinizing hormone & prolactin"],
    schemaName: "LH & PRL",
    sampleType: "Serum",
    placeholderNames: ["result", "result / findings", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureLeadLevelTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["leadlevel-introducing", "lead level", "blood lead level", "lead (pb)"],
    schemaName: "LeadLevel-Introducing",
    sampleType: "Whole Blood",
    placeholderNames: ["result", "result / findings", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureFactorIiMutationTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE UPPER(COALESCE(code, '')) = 'PF011' OR LOWER(name) IN ('factor ii mutation', 'prothrombin mutation', 'f2 mutation')");
  const fields = getFallbackReportParameters({ name: "Factor II Mutation" });
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length === 1 && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result" && !String(parameters[0].unit || "").trim() && !String(parameters[0].normal_range || "").trim() && !String(parameters[0].calculation_formula || "").trim() && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Whole Blood", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFactorViiiImmunodepletedTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('factor vill immunodepleted', 'factor viii immunodepleted')");
  const fields = getFallbackReportParameters({ name: "Factor VIII Immunodepleted" });
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length === 1 && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result" && !String(parameters[0].unit || "").trim() && !String(parameters[0].normal_range || "").trim() && !String(parameters[0].calculation_formula || "").trim() && (!parameters[0].entry_mode || parameters[0].entry_mode === "manual");
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Citrated Plasma", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFemaleInfertilityProfileTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('femaleinfertilityprofile', 'female infertility profile', 'female infertility panel')");
  const fields = getFallbackReportParameters({ name: "FemaleInfertilityProfile" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFernTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('ferntest (coll.charges 10o/extra)', 'fern test', 'cervical mucus fern test')");
  const fields = getFallbackReportParameters({ name: "FernTest (Coll.Charges 10o/extra)" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Cervical Mucus", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureWuchereriaBancroftiAntigenTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) = 'filaria (wuchereria bancrofti) antigenedta blo..immuno../'");
  const fields = getFallbackReportParameters({ name: "Filaria (Wuchereria Bancrofti) AntigenEDTA Blo..Immuno../" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["EDTA Whole Blood", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFilariaAntigenTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) = 'filaria antigen'");
  const fields = getFallbackReportParameters({ name: "Filaria Antigen" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFluidAspirationCytologyTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('fluid aspiration&cytology', 'fluid aspiration & cytology', 'fluid aspiration cytology')");
  const fields = getFallbackReportParameters({ name: "Fluid Aspiration&Cytology" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Body Fluid", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFoetalHaemoglobinTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('foetal haemoglobin', 'fetal haemoglobin', 'fetal hemoglobin')");
  const fields = getFallbackReportParameters({ name: "Foetal Haemoglobin" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Whole Blood", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFoetalHaemoglobinByHplcTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('foetal haemoglobin by hplc', 'fetal haemoglobin by hplc', 'fetal hemoglobin by hplc')");
  const fields = getFallbackReportParameters({ name: "Foetal Haemoglobin by HPLC" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Whole Blood", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFreeBetaHcgTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('free beta hcg', 'free beta hcg quantitative', 'free β-hcg')");
  const fields = getFallbackReportParameters({ name: "Free Beta hCG" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFreeCholesterolTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('free cholesterol', 'cholesterol free', 'non-esterified cholesterol', 'unesterified cholesterol')");
  const fields = getFallbackReportParameters({ name: "Free Cholesterol" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 4 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks", "clinicaldetails", "findings", "impression", "advice"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFreeEstradiolTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('free estradiol', 'estradiol free', 'free e2', 'estradiol free fraction')");
  const fields = getFallbackReportParameters({ name: "Free Estradiol" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFreePsaTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('free p s a', 'free psa', 'f-psa', 'free prostate-specific antigen')");
  const fields = getFallbackReportParameters({ name: "Free P S A" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFreeTestosteroneTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('free testosterone', 'testosterone free', 'free t', 'free androgen testosterone')");
  const fields = getFallbackReportParameters({ name: "Free Testosterone" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureGad65AntibodyTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('gad65 antibody', 'gad 65 antibody', 'gad65 ab', 'gad65')");
  const fields = getFallbackReportParameters({ name: "GAD65 Antibody" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureGh90MinutesAfterGlucoseTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('gh (90 minutes after glucose)', 'gh 90 minutes after glucose', 'growth hormone 90 minutes after glucose')");
  const fields = getFallbackReportParameters({ name: "GH (90 Minutes after Glucose)" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureGhFastingGlucoseTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('gh (fasting + glucose)', 'gh fasting + glucose', 'growth hormone fasting + glucose')");
  const fields = getFallbackReportParameters({ name: "GH (Fasting + Glucose)" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum / plasma, as validated by laboratory", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureGrowthHormoneTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('gh (growth hormone)', 'growth hormone', 'human growth hormone', 'hgh', 'somatotropin')");
  const fields = getFallbackReportParameters({ name: "GH (Growth Hormone)" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureGlucoseToleranceTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('gtt (glucose tolerance test)', 'glucose tolerance test', 'oral glucose tolerance test', 'ogtt')");
  const fields = getFallbackReportParameters({ name: "GTT (Glucose Tolerance Test)" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Plasma / serum, as validated by laboratory", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureGastrinLevelTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('gastrin level', 'gastrin', 'serum gastrin')");
  const fields = getFallbackReportParameters({ name: "Gastrin Level" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureRandomGlucoseTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('glucose random', 'random glucose', 'random blood glucose')");
  const fields = getFallbackReportParameters({ name: "Glucose Random" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Plasma / serum, as validated by laboratory", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFungusCultureTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('fungus culture', 'fungal culture', 'mycological culture')");
  const fields = getFallbackReportParameters({ name: "Fungus Culture" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 4 && parameters.every((parameter) => ["cultureresult", "organismisolated", "antibioticsensitivity", "antifungalsusceptibility", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Specify specimen / collection site", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureFungusCultureSensitivityTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('fungus culture & sensitivity', 'fungal culture & sensitivity', 'fungus culture and sensitivity', 'fungal culture and sensitivity')");
  const fields = getFallbackReportParameters({ name: "Fungus Culture & Sensitivity" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 4 && parameters.every((parameter) => ["afbcultureresult", "cultureresult", "organismisolated", "drugsensitivity", "antibioticsensitivity", "antifungalsusceptibility", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Specify specimen / collection site", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensurePrealbuminTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Prealbumin", "Prealbumin (Transthyretin)", "Transthyretin"],
    createName: "Prealbumin",
    createCode: "PREALBUMIN",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Prealbumin, Serum",
    parameterAliases: ["Prealbumin", "Transthyretin"],
    unit: "mg/dL",
    normalRange: "16.00 - 30.00",
  });
}

async function ensureHaptoglobinTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Haptoglobin", "Haptoglobin (Serum)", "Serum Haptoglobin"],
    createName: "Haptoglobin",
    createCode: "HAPTOGLOBIN",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Haptoglobin, Serum",
    parameterAliases: ["Haptoglobin", "Serum Haptoglobin"],
    unit: "mg/dL",
    normalRange: "41.00 - 165.00",
  });
}

async function ensureGramStainBacterialVaginosisTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Gram Stain for Bacterial Vaginosis (BV)", "Bacterial Vaginosis (BV) Gram Stain", "Nugent Score"],
    createName: "Gram Stain for Bacterial Vaginosis (BV)",
    createCode: "BV",
    category: "Microbiology",
    sampleType: "Vaginal Swab",
    turnaroundHours: 24,
    parameterName: "Nugent Score",
    parameterAliases: ["Nugent Score / Manual Micro Comment", "Manual Micro Comment"],
    unit: "",
    normalRange: "0 - 3",
  });
}

async function ensureAldolaseTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Aldolase", "Aldolase (Serum)", "Serum Aldolase"],
    createName: "Aldolase",
    createCode: "ALDOLASE",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Aldolase, Serum",
    parameterAliases: ["Aldolase", "Serum Aldolase"],
    unit: "U/L",
    normalRange: "< 7.60",
  });
}

async function ensureUrineProteinCreatinineRatioTestConfiguration() {
  let tests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (LOWER(?), LOWER(?), LOWER(?))
     ORDER BY id ASC`,
    ["Urine Protein - Creatinine Ratio (UPCR)", "Urine Protein Creatinine Ratio", "UPCR"]
  );

  if (!tests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Urine Protein - Creatinine Ratio (UPCR)", "UPCR", "Biochemistry", "Urine", 24, buildNow()]
    );
    tests = [{ id: created.id }];
  }

  const parameters = [
    { name: "Protein Total", aliases: ["Urine Protein", "Protein"], unit: "mg/dL", range: "< 14.00", entryMode: "manual", formula: null, precision: null },
    { name: "Creatinine", aliases: ["Urine Creatinine"], unit: "mg/dL", range: "24.00 - 392.00", entryMode: "manual", formula: null, precision: null },
    { name: "Protein Creatinine Ratio", aliases: ["Urine Protein Creatinine Ratio", "UPCR"], unit: "mg/mg", range: "< 0.20", entryMode: "calculated", formula: "{Protein Total} / {Creatinine}", precision: 2 },
  ];

  for (const test of tests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["Urine", 24, test.id]
    );

    for (const [index, definition] of parameters.entries()) {
      const names = [definition.name, ...definition.aliases];
      const placeholders = names.map(() => "LOWER(?)").join(", ");
      const parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) IN (${placeholders})
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [test.id, ...names]
      ) || (index === 0 ? await get(
        "SELECT id FROM test_parameters WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?) ORDER BY display_order ASC, id ASC LIMIT 1",
        [test.id, "Result"]
      ) : null);

      if (parameter) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?
           WHERE id = ?`,
          [definition.name, definition.unit, definition.range, index + 1, definition.entryMode, definition.formula, definition.precision, parameter.id]
        );
        continue;
      }

      await run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order, entry_mode, calculation_formula, calculation_precision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [test.id, definition.name, definition.unit, definition.range, index + 1, definition.entryMode, definition.formula, definition.precision]
      );
    }
  }
}

async function ensureAlbuminCreatinineRatioTestConfiguration() {
  const tests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (LOWER(?), LOWER(?), LOWER(?), LOWER(?))
        OR LOWER(name) LIKE '%albumin%creatinine%ratio%'
        OR LOWER(COALESCE(code, '')) = 'acr'
     ORDER BY id ASC`,
    [
      "ACR (Albumin-Creatinine Ratio)",
      "Albumin Creatinine Ratio",
      "Urine Albumin Creatinine Ratio",
      "ACR",
    ]
  );

  const parameters = [
    { name: "Urine Albumin", aliases: ["Albumin", "Microalbumin", "Urinary Albumin", "Result"], unit: "mg/L", range: "", entryMode: "manual", formula: null, precision: null },
    { name: "Urine Creatinine", aliases: ["Creatinine", "Urinary Creatinine"], unit: "mg/dL", range: "", entryMode: "manual", formula: null, precision: null },
    { name: "Albumin Creatinine Ratio (ACR)", aliases: ["Albumin Creatinine Ratio", "ACR", "UACR"], unit: "mg/g creatinine", range: "< 30.00", entryMode: "calculated", formula: "{Urine Albumin} / {Urine Creatinine} * 100", precision: 1 },
  ];

  for (const test of tests) {
    await run(
      "UPDATE tests SET category = ?, sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["Biochemistry", "Spot Urine", 24, test.id]
    );

    for (const [index, definition] of parameters.entries()) {
      const names = [definition.name, ...definition.aliases];
      const placeholders = names.map(() => "LOWER(?)").join(", ");
      const parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) IN (${placeholders})
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [test.id, ...names]
      );

      if (parameter) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?
           WHERE id = ?`,
          [definition.name, definition.unit, definition.range, index + 1, definition.entryMode, definition.formula, definition.precision, parameter.id]
        );
        continue;
      }

      await run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order, entry_mode, calculation_formula, calculation_precision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [test.id, definition.name, definition.unit, definition.range, index + 1, definition.entryMode, definition.formula, definition.precision]
      );
    }
  }
}

async function ensurePostPrandialBloodSugarTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Glucose PP (Post Prandial)", "Post Prandial Blood Sugar (PPBS)", "Post Prandial Blood Sugar", "PPBS"],
    createName: "Post Prandial Blood Sugar (PPBS)",
    createCode: "PPBS",
    category: "Biochemistry",
    sampleType: "Plasma",
    turnaroundHours: 24,
    parameterName: "Glucose, Post Prandial, 2 Hours, Plasma",
    parameterAliases: ["Glucose PP (Post Prandial)", "Post Prandial Blood Sugar", "PPBS"],
    unit: "mg/dL",
    normalRange: "100.00 - 140.00",
  });
}

async function ensureTacrolimusTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Tacrolimus", "Tacrolimus (Whole Blood)", "FK506"],
    createName: "Tacrolimus",
    createCode: "TACROLIMUS",
    category: "Biochemistry",
    sampleType: "Whole Blood (3 ml)",
    turnaroundHours: 24,
    parameterName: "Tacrolimus, Whole Blood",
    parameterAliases: ["Tacrolimus", "FK506"],
    unit: "mcg/L",
    normalRange: "< 10.00",
  });
}

async function ensurePhosphorusTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Phosphorus (Serum)", "Inorganic Phosphorus (Serum)", "Phosphorus", "Phosphate"],
    createName: "Phosphorus (Serum)",
    createCode: "PHOSPHORUS",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Phosphorus, Serum",
    parameterAliases: ["Inorganic Phosphorus (Serum)", "Phosphate"],
    unit: "mg/dL",
    normalRange: "2.40 - 5.10",
  });
}

async function ensureUrineInorganicPhosphorusTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["inorganic phosphorus (urine)", "inorganic phosphorus urine", "urine inorganic phosphorus", "phosphorus urine"],
    schemaName: "Inorganic Phosphorus (Urine)",
    sampleType: "Urine",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureFreeInsulinTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["insulin (free)", "free insulin", "insulin free", "insulin free and total"],
    schemaName: "Insulin (Free)",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureMidnightInsulinTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["insulin (midnight)", "midnight insulin", "insulin midnight"],
    schemaName: "Insulin (Midnight)",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureJointFluidAfbStainTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["joint fluid for afb stain", "joint fluid afb stain", "synovial fluid for afb stain", "synovial fluid afb stain", "afb stain joint fluid"],
    schemaName: "Joint Fluid for AFB Stain",
    sampleType: "Joint (Synovial) Fluid",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSynovialFluidCalciumConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["joint fluid for calcium", "joint fluid calcium", "calcium joint fluid", "synovial fluid for calcium", "synovial fluid calcium"],
    schemaName: "Synovial Fluid for Calcium",
    sampleType: "Joint (Synovial) Fluid",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSynovialFluidCrystalConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["joint fluid for crystals", "joint fluid crystals", "synovial fluid for crystals", "synovial fluid crystals", "crystal examination synovial fluid"],
    schemaName: "Synovial Fluid for Crystals",
    sampleType: "Joint (Synovial) Fluid",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureSynovialFluidUricAcidConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["joint fluid for uric acid", "joint fluid uric acid", "uric acid joint fluid", "synovial fluid for uric acid", "synovial fluid uric acid"],
    schemaName: "Synovial Fluid for Uric Acid",
    sampleType: "Joint (Synovial) Fluid",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureT3UltraSensitiveTshConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["t3 & us-tsh", "t3 &us-tsh", "t3 and us-tsh", "t3 ultra-sensitive tsh"],
    schemaName: "T3 & US-TSH",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureT4UltraSensitiveTshConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["t4 & us-tsh", "t4 &us-tsh", "t4 and us-tsh", "t4 ultra-sensitive tsh"],
    schemaName: "T4 & US-TSH",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureTbIgaConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["tb iga", "tuberculosis iga", "mycobacterium tuberculosis iga"],
    schemaName: "TB IgA",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureTbIgmConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["tb igm", "tuberculosis igm", "mycobacterium tuberculosis igm"],
    schemaName: "TB IgM",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureThyroxineBindingGlobulinConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["tbg (thyroxine binding globulin)", "thyroxine binding globulin", "tbg"],
    schemaName: "TBG (Thyroxine Binding Globulin)",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureTotalDifferentialCountConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["tc & dc", "tc and dc", "total count differential count", "tlc dlc"],
    schemaName: "TC & DC",
    sampleType: "EDTA Whole Blood",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureTotalDifferentialCountEsrConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["tc, dc & esr", "tc dc esr", "total count differential count esr", "tlc dlc esr"],
    schemaName: "TC, DC & ESR",
    sampleType: "EDTA Whole Blood",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureTotalDifferentialCountMalariaParasiteConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["tc, dc & mp", "tc dc mp", "total count differential count mp", "tlc dlc mp", "total count differential count malaria parasite"],
    schemaName: "TC, DC & MP",
    sampleType: "EDTA Whole Blood / Peripheral Blood Smear",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureTaeniaEchinococcusConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["taenia echinococcus", "taenia / echinococcus", "taenia echinococcus serology", "taenia and echinococcus"],
    schemaName: "Taenia Echinococcus",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureTesticularCancerMonitorProfileConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["testicular cancer monitor profile", "testicular cancer monitoring profile", "testicular cancer markers", "testicular tumour marker monitoring"],
    schemaName: "Testicular Cancer Monitor Profile",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureTesticularFunctionProfileConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["testicular function profile", "testicular function", "male gonadal function profile", "male hormone profile"],
    schemaName: "Testicular Function Profile",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureThalassemiaProfileConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["thalassemia profile", "thalassaemia profile", "thalassemia screening profile", "thalassaemia screening profile"],
    schemaName: "Thalassemia Profile",
    sampleType: "EDTA Whole Blood",
    placeholderNames: ["result", "findings", "result / findings", "impression", "comments", "comment", "remarks"],
  });
}

async function ensureThroatSwabCultureConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('throat swab culture', 'throat culture', 'pharyngeal swab culture')"
  );

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const isBlankManual = field => !String(field.unit || "").trim()
      && !String(field.normal_range || "").trim()
      && !String(field.calculation_formula || "").trim()
      && (!field.entry_mode || field.entry_mode === "manual");
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && isBlankManual(parameters[0]);
    const legacyCulture = parameters.length === 4
      && parameters.map(field => String(field.parameter_name || "").trim().toLowerCase()).join("|")
        === "culture result|organism isolated|antibiotic sensitivity|comments"
      && parameters.every(isBlankManual);
    const legacyImportedCulture = parameters.length === 4
      && parameters.map(field => String(field.parameter_name || "").trim().toLowerCase()).join("|")
        === "afb culture result|organism isolated|drug sensitivity|comments"
      && parameters.every(isBlankManual);
    if (parameters.length && !placeholder && !legacyCulture && !legacyImportedCulture) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 12) continue;
    const reused = legacyCulture
      ? new Map([[2, parameters[0].id], [4, parameters[1].id], [9, parameters[2].id], [10, parameters[3].id]])
      : placeholder ? new Map([[2, parameters[0].id]]) : new Map();

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Throat Swab", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (reused.has(index)) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, reused.get(index)]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureThroatSwabCultureSensitivityConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all(
    "SELECT id, name, sample_type, report_body FROM tests WHERE LOWER(name) IN ('throat swab culture & sensitivity', 'throat swab culture and sensitivity', 'throat culture & sensitivity', 'throat culture and sensitivity')"
  );

  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;

    const parameters = await db.all(
      `SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula
       FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC`,
      [test.id]
    );
    const isBlankManual = field => !String(field.unit || "").trim()
      && !String(field.normal_range || "").trim()
      && !String(field.calculation_formula || "").trim()
      && (!field.entry_mode || field.entry_mode === "manual");
    const placeholder = parameters.length === 1
      && String(parameters[0].parameter_name || "").trim().toLowerCase() === "result"
      && isBlankManual(parameters[0]);
    const legacyCulture = parameters.length === 4
      && parameters.map(field => String(field.parameter_name || "").trim().toLowerCase()).join("|")
        === "culture result|organism isolated|antibiotic sensitivity|comments"
      && parameters.every(isBlankManual);
    const legacyImportedCulture = parameters.length === 4
      && parameters.map(field => String(field.parameter_name || "").trim().toLowerCase()).join("|")
        === "afb culture result|organism isolated|drug sensitivity|comments"
      && parameters.every(isBlankManual);
    // Upgrade only untouched, known legacy imported structures.
    if (parameters.length && !placeholder && !legacyCulture && !legacyImportedCulture) continue;

    const fields = getFallbackReportParameters({ name: test.name });
    if (fields.length !== 14) continue;
    const reused = (legacyCulture || legacyImportedCulture)
      ? new Map([[2, parameters[0].id], [4, parameters[1].id], [9, parameters[2].id], [12, parameters[3].id]])
      : placeholder ? new Map([[2, parameters[0].id]]) : new Map();

    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) {
        await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Throat Swab", test.id]);
      }
      for (const [index, field] of fields.entries()) {
        if (reused.has(index)) {
          await db.run(
            "UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ? WHERE id = ?",
            [field.parameterName, field.unit, field.normalRange, index + 1, reused.get(index)]
          );
        } else {
          await db.run(
            `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order)
             VALUES (?, ?, ?, ?, 'manual', ?)`,
            [test.id, field.parameterName, field.unit, field.normalRange, index + 1]
          );
        }
      }
    });
  }
}

async function ensureAlkalinePhosphataseTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["ALP (Alkaline Phosphatase)", "Alkaline Phosphatase (ALP)", "Alkaline Phosphatase", "ALP"],
    createName: "ALP (Alkaline Phosphatase)",
    createCode: "ALP",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Alkaline Phosphatase, Serum",
    parameterAliases: ["Alkaline Phosphatase (ALP)", "Alkaline Phosphatase", "ALP"],
    unit: "U/L",
    normalRange: "30.00 - 120.00",
  });
}

async function ensureClotRetractionTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Clot Retraction Test", "Clot Retraction Time", "Clot Retraction"],
    createName: "Clot Retraction Test",
    createCode: "CLOTRETRACTION",
    category: "Hematology",
    sampleType: "Whole Blood (3 ml)",
    turnaroundHours: 24,
    parameterName: "Clot Retraction Test",
    parameterAliases: ["Clot Retraction Time", "Clot Retraction"],
    unit: "%",
    normalRange: "48.00 - 64.00",
  });
}

async function ensureGroupBStrepTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Group B Streptococcus (GBS)", "Group B Strep (GBS)", "Streptococcus Group B Antigen Detection"],
    createName: "Group B Streptococcus (GBS)",
    createCode: "GBS",
    category: "Microbiology",
    sampleType: "Cardial",
    turnaroundHours: 24,
    parameterName: "Group B Streptococcus",
    parameterAliases: ["Streptococcus Group B Antigen Detection"],
    unit: "",
    normalRange: "Negative",
  });
}

async function ensureFungusKohPreparationTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["KOH Preparation", "KOH Preparation for demonstration of fungus", "Fungus Routine, KOH Preparation"],
    createName: "Fungus Routine, KOH Preparation",
    createCode: "KOH",
    category: "Microbiology",
    sampleType: "Skin/Nail",
    turnaroundHours: 24,
    parameters: [
      { name: "Type of Specimen", aliases: ["Specimen Type", "Specimen"] },
      { name: "Yeast Cells" },
      { name: "Yeast Cells Grade" },
      { name: "Pseudohyphae" },
      { name: "Pseudohyphae Grade" },
      { name: "Fungal Spores" },
      { name: "Fungal Spores Grade" },
      { name: "Fungal Hyphae" },
      { name: "Fungal Hyphae Grade" },
      { name: "Others" },
      { name: "Others Grade" },
      { name: "Impression" },
    ],
  });
}

async function ensureAlbertStainKlbTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Albert Stain of Smears for KLB",
      "Albert Stain of Smear for KLB",
      "Albert Stain for KLB",
      "Throat Swab for KLB",
      "Throat Swab KLB",
    ],
    createName: "Albert Stain of Smears for KLB",
    createCode: "ALBERTKLB001",
    category: "Microbiology",
    sampleType: "Throat Swab",
    turnaroundHours: 24,
    parameters: [
      {
        name: "Albert Stain Microscopy",
        aliases: ["Albert Stain Findings", "Microscopy Findings", "Findings"],
        unit: "",
        normalRange: "No bacilli morphologically suggestive of KLB seen",
        entryMode: "manual",
      },
      {
        name: "Metachromatic Granules",
        aliases: ["Metachromatic Granules Result", "Granules"],
        unit: "",
        normalRange: "Not seen",
        entryMode: "manual",
      },
      { name: "Impression", aliases: ["Interpretation", "Result / Impression"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureBaccalSmearBrrBodyTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["BACCAL Smear for BRR Body", "Buccal Smear for Barr Body", "Buccal Smear for Sex Chromation", "Buccal Smear for Sex Chromatin", "Buccal SmearforSexChromation(B..)"],
    createName: "BACCAL Smear for BRR Body",
    createCode: "BACCALSMEARBRRBODY001",
    category: "Cytology",
    sampleType: "Buccal Smear",
    turnaroundHours: 24,
    parameters: [
      { name: "Specimen / Collection Site", aliases: ["Specimen", "Collection Site", "Site"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Collection Date / Time", aliases: ["Collection Date and Time", "Collection Time"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Clinical Indication", aliases: ["Clinical History", "Clinical Details", "Indication"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Stain / Method", aliases: ["Stain", "Method", "Staining Method"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Smear Adequacy", aliases: ["Specimen Adequacy", "Adequacy"], unit: "", normalRange: "Laboratory adequacy criteria", entryMode: "manual" },
      { name: "Epithelial Cells Examined", aliases: ["Cells Examined", "Total Cells Examined"], unit: "cells", normalRange: "Laboratory adequacy criteria", entryMode: "manual" },
      { name: "Barr-body Positive Cells", aliases: ["Barr Body Positive Cells", "Positive Cells"], unit: "cells", normalRange: "", entryMode: "manual" },
      { name: "Barr-body Positive Nuclei (%)", aliases: ["Barr Body Positive Nuclei (%)", "Barr Body Percentage", "Positive Nuclei (%)"], unit: "%", normalRange: "Laboratory-validated / stain-specific interpretive cut-off", entryMode: "calculated", formula: "{Barr-body Positive Cells} / {Epithelial Cells Examined} * 100", precision: 1 },
      { name: "Sex Chromatin (Barr Body) Finding", aliases: ["Barr Body Finding", "Sex Chromatin Finding", "Barr Body Result", "Result"], unit: "", normalRange: "Laboratory-validated interpretive criteria", entryMode: "manual" },
      { name: "Cytomorphologic Findings", aliases: ["Cytology Findings", "Microscopic Findings", "Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Interpretation / Impression", aliases: ["Interpretation", "Impression", "Result / Impression"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Limitations / Notes", aliases: ["Limitations", "Note", "Notes"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

async function ensureAutoimmuneProfileTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Autoimmune Profile"],
    createName: "Autoimmune Profile",
    createCode: "AUTOIMMUNEPROFILE001",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 48,
    parameters: [
      {
        name: "ANA Screen / Result",
        aliases: ["ANA Screen", "ANA Result", "Antinuclear Antibody", "Antinuclear Antibodies", "ANA Direct"],
        unit: "",
        normalRange: "Negative / below the laboratory screening threshold",
        entryMode: "manual",
      },
      {
        name: "ANA Titer",
        aliases: ["ANA Titre", "Antinuclear Antibody Titer", "Antinuclear Antibody Titre"],
        unit: "",
        normalRange: "Laboratory-validated reporting threshold (when IFA is performed)",
        entryMode: "manual",
      },
      {
        name: "ANA Pattern (ICAP)",
        aliases: ["ANA Pattern", "ANA IFA Pattern", "Antinuclear Antibody Pattern", "ICAP Pattern"],
        unit: "",
        normalRange: "",
        entryMode: "manual",
      },
      {
        name: "Anti-dsDNA Antibody",
        aliases: ["Anti-dsDNA", "Anti dsDNA", "Anti-DNA (ds) Antibody", "Anti-DNA (DS) Ab Qn", "Double-Stranded DNA Antibody"],
        unit: "IU/mL",
        normalRange: "Assay-specific reference interval",
        entryMode: "manual",
      },
      {
        name: "Complement C3",
        aliases: ["Complement C3, Serum", "C3 Complement", "C3, Serum", "C3"],
        unit: "mg/dL",
        normalRange: "Laboratory- and age-specific reference interval",
        entryMode: "manual",
      },
      { name: "Clinical Indication", aliases: ["Clinical History", "Clinical Details", "Indication"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Method / Platform", aliases: ["Method", "Platform", "Assay Method"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Interpretation / Findings", aliases: ["Result / Findings", "Overall Findings", "Interpretation", "Findings"], unit: "", normalRange: "", entryMode: "manual" },
      { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "", entryMode: "manual" },
    ],
  });
}

// Some installations import these from the legacy catalogue. Add only
// missing entries, leaving existing prices, fields and active flags intact.
async function addSputumCultureTests() {
  const items = [
    { name: 'Sputum Culture & Sensitivity', code: 'SPUTUMCS',
      aliases: ['Sputum Culture and Sensitivity', 'Sputum Culture Sensitivity', 'Sputum C/S', 'Sputum CS', 'Sputum Culture'] },
    { name: 'Sputum Culture (Non AFB)', code: 'SPUTUMNONAFB',
      aliases: ['Sputum Culture Non AFB', 'Non AFB Sputum Culture', 'Sputum Bacterial Culture'] },
  ];
  return addMissingSputumTests(items);
}

async function addDailySputumAfbTests() {
  const { variants } = require('../config/sputumAfb');
  return addMissingSputumTests(variants);
}

async function addMissingSputumTests(items) {
  await transaction(async () => {
    for (const item of items) {
      const names = [item.name, ...(item.aliases || [])].map(name => name.toLowerCase());
      const existing = await get(`SELECT id FROM tests WHERE lower(trim(name)) IN (${names.map(() => '?').join(',')}) OR code = ? COLLATE NOCASE`, [...names, item.code]);
      if (existing) continue;
      const created = await run(
        "INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours) VALUES (?, ?, 'Microbiology', 'Sputum', 0, ?)",
        [item.name, item.code, (item.days || 1) * 24]
      );
      for (const [index, field] of getFallbackReportParameters(item).entries()) {
        await run("INSERT INTO test_parameters (test_id, parameter_name, display_order, entry_mode, unit, normal_range) VALUES (?, ?, ?, 'manual', '', '')",
          [created.id, field.parameterName, index + 1]);
      }
    }
  });
}

async function ensureSputumAfbTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Sputum AFB Stain", "Sputum Examination, AFB", "Sputum AFB Examination"],
    createName: "Sputum Examination, AFB",
    createCode: "SPUTUMAFB",
    category: "Microbiology",
    sampleType: "Sputum",
    turnaroundHours: 24,
    parameters: [
      { name: "Type of Specimen", aliases: ["Specimen Type", "Specimen"] },
      { name: "Auramine Result" },
      { name: "Auramine Grade" },
      { name: "Ziehl Neelsen Result", aliases: ["Ziehl-Neelsen Result"] },
      { name: "Ziehl Neelsen Grade", aliases: ["Ziehl-Neelsen Grade"] },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: [
      "AFB(Z-NStain)",
      "AFB (Z-N Stain)",
      "AFB Z-N Stain",
      "AFB Ziehl-Neelsen Stain",
      "AFB Ziehl Neelsen Stain",
    ],
    createName: "AFB (Z-N Stain)",
    createCode: "AFBZN",
    category: "Microbiology",
    sampleType: "Sputum / Pus",
    turnaroundHours: 24,
    parameters: [
      { name: "AFB Smear Result", aliases: ["Ziehl Neelsen Result", "Ziehl-Neelsen Result", "Findings", "Result"], normalRange: "No acid-fast bacilli seen" },
      { name: "AFB Smear Grade", aliases: ["Ziehl Neelsen Grade", "Ziehl-Neelsen Grade", "Grade", "Impression"], normalRange: "Scanty / 1+ / 2+ / 3+" },
      { name: "Comments", aliases: ["Comment", "Remarks"] },
    ],
  });

  await ensureReportTableTestConfiguration({
    names: [
      "AFB Culture & Sensitivity",
      "AFB Culture and Sensitivity",
      "AFB Culture & Sensitivity (Bactec method)",
      "AFB Culture and Sensitivity (Bactec Method)",
    ],
    createName: "AFB Culture & Sensitivity",
    createCode: "AFBCULTURESENS",
    category: "Microbiology",
    sampleType: "Sputum/Pus",
    turnaroundHours: 1008,
    parameters: [
      { name: "AFB Culture Result", aliases: ["Culture Result", "AFB Culture", "Result"], normalRange: "No growth" },
      { name: "Organism Isolated", aliases: ["Organism", "Isolate"] },
      { name: "Drug Sensitivity", aliases: ["Drug Susceptibility", "Sensitivity", "Susceptibility"] },
      { name: "Comments", aliases: ["Comment", "Remarks"] },
    ],
  });
}

// The catalogue specimen is only a default. AFB work can be performed on a
// wide range of submitted material, so every AFB report also needs a manual
// result-entry field recording what was actually received (for example cough
// specimen, stool, aspirate, or a site-specific swab).
async function ensureAfbReportSpecimenEntryConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, name, code FROM tests WHERE COALESCE(active, 1) = 1");
  const normalized = value => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const isAfbReport = test => {
    const name = normalized(test.name);
    const code = normalized(test.code);
    return !name.includes("nonafb")
      && !code.includes("nonafb")
      && (name.includes("afb") || code.includes("afb") || name.includes("acidfastbacilli"));
  };
  const specimenFieldNames = new Set([
    "specimen",
    "specimentype",
    "typeofspecimen",
    "specimensampletype",
    "specimencollectionsite",
    "specimenaspirationsite",
    "specimenwoundsite",
  ]);

  for (const test of tests.filter(isAfbReport)) {
    const parameters = await db.all(
      "SELECT parameter_name FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC",
      [test.id],
    );
    if (parameters.some(parameter => specimenFieldNames.has(normalized(parameter.parameter_name)))) continue;

    await db.transaction(async () => {
      // Put the manually typed specimen first in result entry without changing
      // any stored historical result values.
      await db.run("UPDATE test_parameters SET display_order = display_order + 1 WHERE test_id = ?", [test.id]);
      await db.run(
        `INSERT INTO test_parameters
         (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order)
         VALUES (?, ?, '', '', 'manual', NULL, NULL, 1)`,
        [test.id, "Specimen / Sample Type"],
      );
    });
  }
}

async function ensureStoolCultureTestConfiguration() {
  const names = ["Stool Culture", "Stool Culture & Sensitivity", "Enteric Stool Culture"];
  const existing = await all(
    "SELECT id FROM tests WHERE LOWER(name) IN (" + names.map(() => "LOWER(?)").join(", ") + ") "
      + "UNION SELECT id FROM tests WHERE UPPER(COALESCE(code, '')) = 'STOOLCULTURE'",
    names
  );
  if (!existing.length) {
    await ensureReportTableTestConfiguration({
      names,
      createName: "Stool Culture",
      createCode: "STOOLCULTURE",
      category: "Microbiology",
      sampleType: "Stool",
      turnaroundHours: 120,
      parameters: getFallbackReportParameters({ name: "Stool Culture" }).map(field => ({
        name: field.parameterName,
        unit: field.unit,
        normalRange: field.normalRange,
      })),
    });
    return;
  }
  await ensureBlankReportFormatConfiguration({ all, get, run, transaction }, {
    names: names.map(name => name.toLowerCase()),
    schemaName: "Stool Culture",
    sampleType: "Stool",
    sampleTypePattern: /^stool/i,
    placeholderNames: ["culture stool", "culture result", "stool culture", "comments", "comment", "remarks", "result", "findings", "impression"],
  });

  // Some legacy imports carry only "Culture, Stool" (with "Absent" as a
  // reference) plus comments. It is still an empty template, not a result
  // schema, so upgrade it only when it has never been used or bundled.
  const legacyTests = await all(
    "SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN (" + names.map(() => "LOWER(?)").join(", ") + ")",
    names
  );
  const fields = getFallbackReportParameters({ name: "Stool Culture" });
  for (const test of legacyTests) {
    if (String(test.report_body || "").trim()) continue;
    if (await get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await all("SELECT parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const isLegacyTemplate = parameters.length === 2
      && ["culturestool", "cultureresult", "stoolculture"].includes(String(parameters[0].parameter_name || "").toLowerCase().replace(/[^a-z0-9]/g, ""))
      && ["comments", "comment", "remarks"].includes(String(parameters[1].parameter_name || "").toLowerCase().replace(/[^a-z0-9]/g, ""))
      && parameters.every((parameter, index) => !String(parameter.unit || "").trim()
        && !String(parameter.calculation_formula || "").trim()
        && (!parameter.entry_mode || parameter.entry_mode === "manual")
        && (!String(parameter.normal_range || "").trim() || (index === 0 && /^absent$/i.test(String(parameter.normal_range).trim()))));
    if (!isLegacyTemplate) continue;
    await transaction(async () => {
      if (!String(test.sample_type || "").trim()) await run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Stool", test.id]);
      await run("DELETE FROM test_parameters WHERE test_id = ?", [test.id]);
      for (const [index, field] of fields.entries()) {
        await run(
          "INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision, display_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          [test.id, field.parameterName, field.unit, field.normalRange, field.entryMode, field.calculationFormula, field.calculationPrecision, index + 1]
        );
      }
    });
  }
}

async function ensureUrineCultureTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Urine Culture", "Urine Culture & Sensitivity"],
    createName: "Urine Culture",
    createCode: "URINECULTURE",
    category: "Microbiology",
    sampleType: "Urine",
    turnaroundHours: 168,
    parameters: [
      { name: "Culture, Urine", aliases: ["Culture Result", "Urine Culture"], normalRange: "Absent" },
      { name: "Comments" },
    ],
  });
}

// Add missing entry fields once, after catalogue restoration. Existing lab
// fields, prices, reference values, report notes and historical results remain intact.
async function addUrineCultureEntryFields() {
  const tests = await all(`SELECT id FROM tests WHERE active = 1 AND (
    LOWER(TRIM(name)) IN ('urine culture', 'urine culture & sensitivity', 'urine culture and sensitivity', 'urine culture c/s')
    OR UPPER(TRIM(COALESCE(code, ''))) = 'URINECULTURE')`);
  const groups = [
    ['Culture, Urine', ['culture urine', 'culture result', 'urine culture', 'result'], ''],
    ['Specimen / Collection Type', ['specimen collection type', 'specimen', 'sample type'], ''],
    ['Report Status', ['report status'], ''],
    ['Organism Isolated', ['organism isolated', 'organism', 'isolate'], ''],
    ['Colony Count', ['colony count', 'colony count quantitation', 'cfu ml'], 'CFU/mL'],
    ['Antimicrobial Susceptibility', ['antimicrobial susceptibility', 'antibiotic sensitivity', 'drug sensitivity', 'sensitivity'], ''],
    ['Culture Method', ['culture method', 'method analyzer', 'method reagent', 'method'], ''],
    ['Comments', ['comments', 'comment', 'remarks'], ''],
  ];
  const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  for (const test of tests) {
    const existing = await all('SELECT parameter_name, display_order FROM test_parameters WHERE test_id = ?', [test.id]);
    const names = new Set(existing.map(row => normalize(row.parameter_name)));
    let order = existing.reduce((max, row) => Math.max(max, Number(row.display_order) || 0), 0);
    for (const [name, aliases, unit] of groups) {
      if (aliases.some(alias => names.has(normalize(alias)))) continue;
      await run('INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, ?, ?)', [test.id, name, unit, '', 'manual', ++order]);
    }
  }
}

// A combined routine examination and culture/susceptibility request. Keep this
// separate from the existing Urine RE and Urine Culture catalogue entries so a
// laboratory can continue to offer each investigation independently.
async function ensureUrineReCultureSensitivityTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: [
      "Urine RE/CS (Routine Examination, Culture & Sensitivity)",
      "Urine RE/CS",
      "Urine R/E C/S",
      "Urine RE C/S",
      "Urine Routine Examination, Culture & Sensitivity",
      "Urine Culture and Sensitivity with Routine Examination",
    ],
    createName: "Urine RE/CS (Routine Examination, Culture & Sensitivity)",
    createCode: "URINERECS",
    category: "Microbiology",
    sampleType: "Urine (preferably clean-catch midstream)",
    turnaroundHours: 72,
    parameters: [
      { name: "Specimen / Collection Type", aliases: ["Specimen", "Sample Type"], normalRange: "Fresh clean-catch midstream urine preferred" },
      { name: "Colour / Appearance", aliases: ["Colour", "Color", "Appearance", "Clarity"], normalRange: "Report actual finding" },
      { name: "Specific Gravity", aliases: ["Urine Specific Gravity", "Sp Gravity"], normalRange: "1.005 - 1.030 (guide; lab-specific)" },
      { name: "pH", aliases: ["Urine pH", "Reaction"], normalRange: "4.6 - 8.0 (guide; lab-specific)" },
      { name: "Protein / Albumin", aliases: ["Protein", "Albumin"], normalRange: "Negative (method-specific)" },
      { name: "Glucose / Sugar", aliases: ["Glucose", "Sugar"], normalRange: "Negative (method-specific)" },
      { name: "Ketones", aliases: ["Ketone", "Acetone"], normalRange: "Negative (method-specific)" },
      { name: "Blood / Haemoglobin", aliases: ["Blood", "Haemoglobin", "Hemoglobin", "Occult Blood"], normalRange: "Negative (method-specific)" },
      { name: "Nitrite", aliases: ["Nitrites"], normalRange: "Negative (method-specific)" },
      { name: "Leukocyte Esterase", aliases: ["Leucocyte Esterase"], normalRange: "Negative (method-specific)" },
      { name: "WBC / Pus Cells", aliases: ["WBC", "Pus Cells", "White Blood Cells", "Leucocytes", "Leukocytes"], normalRange: "Laboratory-validated microscopy interval", unit: "/HPF" },
      { name: "RBC", aliases: ["Red Blood Cells", "Erythrocytes"], normalRange: "Laboratory-validated microscopy interval", unit: "/HPF" },
      { name: "Epithelial Cells", aliases: ["Epithelial Cell"], normalRange: "Report type and quantity" },
      { name: "Casts / Crystals / Yeast, if seen", aliases: ["Casts", "Crystals", "Yeast", "Fungal Elements"], normalRange: "Report actual finding" },
      { name: "Culture Result", aliases: ["Culture, Urine", "Urine Culture", "Result"], normalRange: "No significant growth" },
      { name: "Organism Isolated, if any", aliases: ["Organism", "Isolate"], normalRange: "Report only if isolated" },
      { name: "Colony Count / Quantitation, if reported", aliases: ["Colony Count", "CFU/mL"], normalRange: "Report actual count and unit" },
      { name: "Antimicrobial Susceptibility", aliases: ["Drug Sensitivity", "Sensitivity", "Susceptibility"], normalRange: "Report only for a significant isolate" },
      { name: "Method / Incubation", aliases: ["Culture Method", "Method"], normalRange: "Laboratory-validated method" },
      { name: "Comments / Interpretation", aliases: ["Comments", "Comment", "Remarks", "Interpretation"], normalRange: "" },
    ],
  });
}

async function ensureMalariaParasiteIdentificationTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["MP (Malaria Parasites) Conce Method", "MP (Malaria Parasites) Thick & Thin", "Malaria Parasite Identification"],
    createName: "Malaria Parasite Identification",
    createCode: "MALARIAMP",
    category: "Microbiology",
    sampleType: "Blood (2 ml)",
    turnaroundHours: 1,
    parameterName: "Malaria Parasite Identification",
    parameterAliases: ["MP (Malaria Parasites)", "Malaria Parasite", "MP"],
    unit: "",
    normalRange: "No MP seen in smears examined",
  });
}

async function ensureMycobacteriumCombinedPanelTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Mycobacterial Panel", "Mycobacterium Combined Panel - TB (Combine)", "Mycobacterium Combined Panel"],
    createName: "Mycobacterium Combined Panel - TB (Combine)",
    createCode: "MYCOBACTERIUM",
    category: "Microbiology",
    sampleType: "Sputum",
    turnaroundHours: 72,
    parameters: [
      { name: "Type of Specimen", aliases: ["Specimen Type", "Specimen"] },
      { name: "Mycobacterium tuberculosis Complex", aliases: ["MTB Complex", "Mycobacterium Tuberculosis Complex"], normalRange: "Not Detected" },
      { name: "Non tuberculous Mycobacteria", aliases: ["Non-tuberculous Mycobacteria", "NTM"], normalRange: "Not Detected" },
    ],
  });
}

async function ensureOvaAndParasiteTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Ova and Parasite Examination", "Ova and Parasite Test", "Ova & Parasite Test"],
    createName: "Ova and Parasite Test",
    createCode: "OVAPARASITE",
    category: "Microbiology",
    sampleType: "Stool (5 g)",
    turnaroundHours: 4,
    parameters: [
      { name: "Type of Specimen", aliases: ["Specimen Type", "Specimen"] },
      { name: "Cryptosporidium spp", normalRange: "Negative" },
      { name: "OVA, Cryptosporidium spp", normalRange: "Negative" },
      { name: "LARVA, Cryptosporidium spp", normalRange: "Negative" },
      { name: "OTHER, Cryptosporidium spp", normalRange: "Negative" },
      { name: "Cyclospora spp", normalRange: "Negative" },
      { name: "OVA, Cyclospora spp", normalRange: "Negative" },
      { name: "LARVA, Cyclospora spp", normalRange: "Negative" },
      { name: "OTHER, Cyclospora spp", normalRange: "Negative" },
      { name: "Isospora spp", aliases: ["Cystoisospora spp"], normalRange: "Negative" },
      { name: "Microsporidia spp", normalRange: "Negative" },
      { name: "Strongyloides stercoralis larvae", aliases: ["Strongyloides stercoralis"], normalRange: "Negative" },
    ],
  });
}

async function ensureTripleMarkerTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Triple Marker", "Triple Screening Diagnosis", "Maternal Serum Triple Marker"],
    createName: "Triple Marker",
    createCode: "TRIPLEMARKER",
    category: "Tumor Markers",
    sampleType: "Maternal Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "HCG", aliases: ["hCG", "Human Chorionic Gonadotropin"], unit: "mIU/mL" },
      { name: "AFP", aliases: ["Alpha Feto Protein"], unit: "ng/mL" },
      { name: "Estriol, Free", aliases: ["Free Estriol", "Estriol Free", "E3"], unit: "ng/mL" },
    ],
  });
}

async function ensureDoubleMarkerTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Double Marker", "Dual Marker", "Maternal Serum Dual Marker"],
    createName: "Double Marker",
    createCode: "DOUBLEMARKER",
    category: "Tumor Markers",
    sampleType: "Maternal Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Beta HCG Free", aliases: ["Free Beta HCG", "Free ß-hCG", "Beta hCG"], unit: "ng/mL" },
      { name: "PAPP-A", aliases: ["PAPP A", "Pregnancy Associated Plasma Protein A"], unit: "mIU/mL" },
    ],
  });
}

async function ensurePax8TestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["PAX8", "Pax 8", "PAX 8"],
    createName: "Pax 8",
    createCode: "PAX8",
    category: "Tumor Markers",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 24,
    parameterName: "PAX 8",
    parameterAliases: ["PAX8", "Pax 8", "Result"],
    unit: "",
    normalRange: "Negative",
  });
}

async function ensureGalectin3TestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Galectin-3", "Galectin 3"],
    createName: "Galectin-3",
    createCode: "GALECTIN3",
    category: "Tumor Markers",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 48,
    parameterName: "Galectin-3",
    parameterAliases: ["Galectin 3", "Result"],
    unit: "ng/mL",
    normalRange: "< 22.10",
  });
}

async function ensureHer2TestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["HER2", "HER2 (ERBB2) Amplification", "HER2 FISH"],
    createName: "HER2 (ERBB2) Amplification",
    createCode: "HER2",
    category: "Tumor Markers",
    sampleType: "Formalin fixed paraffin embedded tissue block",
    turnaroundHours: 72,
    parameters: [
      { name: "Specimen", aliases: ["Sample Type", "Result"] },
      { name: "Block No.", aliases: ["Block Number", "Block no"] },
      { name: "Fixation Time", aliases: ["Fixation"], unit: "hours" },
      { name: "Clinical Indication", aliases: ["Indication"] },
      { name: "Cells Counted", aliases: ["Cells Count"], unit: "cells" },
      { name: "Total HER2 Signals", aliases: ["Total Her2 Signals", "HER2 Signals"] },
      { name: "Total CEP17 Signals", aliases: ["Total Cep17 Signals", "CEP17 Signals"] },
      { name: "HER2 Signals Mean per Cell", aliases: ["HER2 Mean per Cell", "Her2 signals mean per cell"], entryMode: "calculated", formula: "{Total HER2 Signals} / {Cells Counted}", precision: 2 },
      { name: "CEP17 Signals Mean per Cell", aliases: ["CEP17 Mean per Cell", "Cep17 signals mean per cell"], entryMode: "calculated", formula: "{Total CEP17 Signals} / {Cells Counted}", precision: 2 },
      { name: "HER2/neu:CEP17 Ratio", aliases: ["Her2/neu:CEP17 ratio", "HER2 CEP17 Ratio"], entryMode: "calculated", formula: "{Total HER2 Signals} / {Total CEP17 Signals}", precision: 2 },
      { name: "Interpretation", aliases: ["HER2 Interpretation"] },
    ],
  });
}

async function ensureDcpTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Des-Gamma Carboxy Prothrombin (DCP)", "DCP", "PIVKA II"],
    createName: "Des-Gamma Carboxy Prothrombin (DCP)",
    createCode: "DCP",
    category: "Tumor Markers",
    sampleType: "Serum (3 ml)",
    turnaroundHours: 4,
    parameterName: "Des-Gamma Carboxy Prothrombin (DCP)",
    parameterAliases: ["DCP", "PIVKA II", "Result"],
    unit: "mAU/mL",
    normalRange: "< 40.00",
  });
}

async function ensureAfpTumorMarkerTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["AFP (Alpha Feto Protein)", "AFP, Tumor Marker", "AFP (Alpha Fetoprotein) Tumor Marker"],
    createName: "AFP (Alpha Fetoprotein), Tumor Marker",
    createCode: "AFPTUMOR",
    category: "Tumor Markers",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "AFP, Tumor Marker, Serum",
    parameterAliases: ["AFP", "Alpha Feto Protein", "Result"],
    unit: "ng/dL",
    normalRange: "200.00 - 400.00",
  });
}

async function ensureCa199TestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["CA 19.9", "CA 19-9", "CA 19-9 (Pancreatic Cancer Marker)"],
    createName: "CA 19-9 (Pancreatic Cancer Marker)",
    createCode: "CA199",
    category: "Tumor Markers",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "CA 19-9, Serum",
    parameterAliases: ["CA 19.9", "CA19-9", "Result"],
    unit: "U/mL",
    normalRange: "< 37.00",
  });
}

async function ensureCa153TestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["CA 15.3", "CA 15-3", "CA 15-3 (Breast Cancer Marker)"],
    createName: "CA 15-3 (Breast Cancer Marker)",
    createCode: "CA153",
    category: "Tumor Markers",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "CA 15-3, Serum",
    parameterAliases: ["CA 15.3", "CA15-3", "Result"],
    unit: "U/mL",
    normalRange: "< 30.00",
  });
}

async function ensureCa125TestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["CA 125", "CA 125 (Ovarian Cancer Marker)"],
    createName: "CA 125 (Ovarian Cancer Marker)",
    createCode: "CA125",
    category: "Tumor Markers",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "CA 125, Serum",
    parameterAliases: ["CA125", "Result"],
    unit: "U/mL",
    normalRange: "< 35.00",
  });
}

async function ensureTroponinITestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Troponin - I", "Troponin I", "Troponin I, High Sensitive"],
    createName: "Troponin - I, High Sensitive",
    createCode: "TROPONINI",
    category: "Cardiology",
    sampleType: "Serum",
    turnaroundHours: 1,
    parameterName: "Troponin - I, High Sensitive, Serum",
    parameterAliases: ["Troponin I", "Troponin-I", "Result"],
    unit: "pg/mL",
    normalRange: "< 26.20",
  });
}

async function ensureTroponinTTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Troponin - T", "Troponin T", "Troponin T, High Sensitive"],
    createName: "Troponin - T, High Sensitive",
    createCode: "TROPONINT",
    category: "Cardiology",
    sampleType: "Serum",
    turnaroundHours: 1,
    parameterName: "Troponin - T, High Sensitive, Serum",
    parameterAliases: ["Troponin T", "Troponin-T", "Result"],
    unit: "pg/mL",
    normalRange: "< 14.00",
  });
}

async function ensureDengueNs1TestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Dengue Fever Antigen, NS1", "Dengue Fever Antigen NS1", "Dengue NS1 Antigen"],
    createName: "Dengue Fever Antigen, NS1",
    createCode: "DENGUENS1",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 8,
    parameterName: "Dengue Fever Antigen, NS1, EIA, Serum",
    parameterAliases: ["Dengue NS1", "NS1 Antigen", "Result"],
    unit: "Index",
    normalRange: "< 0.90",
  });
}

async function ensureDengueIggTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Dengue Fever Antibody, IgG", "Dengue Antibody IgG", "Dengue IgG", "Dengue IgG Antibody"],
    createName: "Dengue Fever Antibody, IgG",
    createCode: "DENGUEIGG",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 8,
    parameterName: "Dengue Fever Antibody, IgG, Serum",
    parameterAliases: ["Dengue IgG", "Dengue Antibody IgG", "Result"],
    unit: "Index",
    normalRange: "< 1.80",
  });
}

async function ensureDengueIgmTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Dengue Fever Antibody, IgM", "Dengue Antibody IgM", "Dengue IgM", "Dengue IgM Antibody"],
    createName: "Dengue Fever Antibody, IgM",
    createCode: "DENGUEIGM",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 8,
    parameterName: "Dengue Fever Antibody, IgM, Serum",
    parameterAliases: ["Dengue IgM", "Dengue Antibody IgM", "Result"],
    unit: "Index",
    normalRange: "< 0.90",
  });
}

async function ensureRastTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Radioallergosorbent (RAST) Test", "Radioallergosorbent (RAST)", "RAST Test", "Immunoglobulin E"],
    createName: "Radioallergosorbent (RAST) Test",
    createCode: "RAST",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Immunoglobulin IgE, Serum",
    parameterAliases: ["Total IgE", "Immunoglobulin E", "IgE", "Result"],
    unit: "kUA/L",
    normalRange: "< 64.00",
  });
}

async function ensureWidalTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Widal Test, Slide", "Widal Slide Agglutination Test", "Widal Test Slide"],
    createName: "Widal Slide Agglutination Test",
    createCode: "WIDALSLIDE",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 8,
    parameters: [
      { name: "Salmonella typhi O (TO)", aliases: ["S. typhi O", "TO"], unit: "Titre", normalRange: "> 1:80" },
      { name: "Salmonella typhi H (TH)", aliases: ["S. typhi H", "TH"], unit: "Titre", normalRange: "> 1:160" },
      { name: "Salmonella paratyphi A, H (AH)", aliases: ["S. paratyphi A H", "AH"], unit: "Titre", normalRange: "> 1:320" },
      { name: "Salmonella paratyphi B, H (BH)", aliases: ["S. paratyphi B H", "BH"], unit: "Titre", normalRange: "> 1:320" },
    ],
  });
}

async function ensureCrpTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["CRP (C-Reactive Protein) Test", "C-Reactive Protein (CRP)", "C-Reactive Protein", "CRP"],
    createName: "C-Reactive Protein (CRP)",
    createCode: "CRP",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 8,
    parameterName: "C-Reactive Protein",
    parameterAliases: ["CRP", "C Reactive Protein", "Result"],
    unit: "mg/dL",
    normalRange: "0.0 - 5.0",
  });
}

async function ensureTyphidotTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Typhi Dot IgG & IgM", "Typhidot Test", "Typhidot", "Typhidot IgG"],
    createName: "Typhidot",
    createCode: "TYPHIDOT",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 8,
    parameters: require('../services/typhidot').fields,
  });
}

async function ensureVdrlTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["VDRL", "RPR TEST", "VDRL (RPR) Test", "VDRL (RPR)", "VDRL Test", "RPR"],
    createName: "VDRL (RPR)",
    createCode: "VDRLRPR",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 8,
    parameterName: "VDRL (RPR), SERUM",
    parameterAliases: ["VDRL", "RPR", "VDRL (RPR)"],
    unit: "Result",
    normalRange: "Non-Reactive",
  });
}

async function ensureHavIggTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Hepatitis A Virus (HAV) IgG", "Anti HAV (Hepatitis A Virus)", "Hepatitis A Antibody (Anti-HAV) IgG", "Anti HAV IgG"],
    createName: "Hepatitis A Antibody (Anti-HAV), IgG, Serum",
    createCode: "HAVIGG",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Anti HAV, IgG, SERUM",
    parameterAliases: ["Anti HAV IgG", "HAV IgG", "Hepatitis A IgG", "Result"],
    unit: "Index",
    normalRange: "< 1.00",
  });
}

async function ensureHavIgmTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Hepatitis A Virus (HAV) IgM", "Hepatitis A Antibody (Anti-HAV) IgM", "Anti HAV IgM"],
    createName: "Hepatitis A Antibody (Anti-HAV), IgM, Serum",
    createCode: "HAVIGM",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Anti HAV, IgM, SERUM",
    parameterAliases: ["Anti HAV IgM", "HAV IgM", "Hepatitis A IgM", "Result"],
    unit: "Index",
    normalRange: "< 0.80",
  });
}

async function ensureHavTotalTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hav total (igg + igm)", "hav total", "hepatitis a total antibody", "hepatitis a total antibodies", "total anti hav"],
    schemaName: "HAV Total (IgG + IgM)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureHbdhTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hbdh (ldh - 1)", "hbdh", "alpha-hydroxybutyrate dehydrogenase", "hydroxybutyrate dehydrogenase", "ldh-1"],
    schemaName: "HBDH (LDH - 1)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureHcvTotalAntibodyTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hcv total (igm + igg)", "hcv total antibody", "hepatitis c total antibody", "total anti hcv", "anti hcv total igm igg"],
    schemaName: "HCV Total (IgM + IgG)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureHbDlcEsrTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hd,dc&esr", "hb,dc&esr", "hb,dlc&esr", "hemoglobin differential count esr"],
    schemaName: "HD,DC&ESR",
    sampleType: "Whole Blood",
    sampleTypePattern: /^(whole\s*blood|blood|edta\s*whole\s*blood)/i,
  });
}

async function ensureHdvAntibodyTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hdv antibody", "anti hdv", "hepatitis d virus antibody", "anti hdv antibody"],
    schemaName: "HDV Antibody",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureHevTotalAntibodyTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hev total (igg + igm)", "hev total", "hepatitis e virus total antibody", "total anti hev"],
    schemaName: "HEV Total (IgG + IgM)",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureHevAntibodyIggTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hepatitis e virus (hev) antibody igg", "hev antibody igg", "hepatitis e antibody igg", "anti hev igg"],
    schemaName: "Hepatitis E Virus (HEV) Antibody IgG",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureHevAntibodyIgmTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hepatitis e virus (hev) antibody igm", "hev antibody igm", "hepatitis e antibody igm", "anti hev igm"],
    schemaName: "Hepatitis E Virus (HEV) Antibody IgM",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureHivIAndIiTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hiv i & ii", "hiv 1 & 2", "hiv 1/2"],
    schemaName: "HIV I & II",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureHlaB27TestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hla b27", "hla-b27", "hla b27 antigen"],
    schemaName: "HLA B27",
    sampleType: "Whole Blood",
    sampleTypePattern: /^(whole\s*blood|blood|edta\s*whole\s*blood)/i,
  });
}

async function ensureHangingDropPreparationTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hanging drop preparation", "hanging drop"],
    schemaName: "Hanging Drop Preparation",
    sampleType: "Stool",
    sampleTypePattern: /^(stool|faeces|feces)/i,
  });
}

async function ensureHcvRapidScreeningTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["HCV Rapid Card Test", "Anti HCV Antibody", "Hepatitis C Virus (HCV) Rapid Screening Test", "HCV Rapid Screening Test", "Hepatitis C Virus (HCV) Test", "HCV Test"],
    createName: "Hepatitis C Virus (HCV) Rapid Screening Test",
    createCode: "HCVRAPID",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "HCV RAPID SCREENING TEST, SERUM",
    parameterAliases: ["HCV Rapid", "HCV Antibody", "Anti HCV", "Result"],
    unit: "Result",
    normalRange: "Non-Reactive",
  });
}

async function ensureHepatitisCRnaPcrQuantitativeTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hepatitis c rna pcr (quantitative)", "hepatitis c rna pcr quantitative", "hcv rna pcr quantitative", "hcv rna quantitative", "hcv quantitative pcr"],
    schemaName: "Hepatitis C RNA PCR (Quantitative)",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureHcvAntibodyIggTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hepatitis c virus (hcv) antibody igg", "hcv antibody igg", "hepatitis c antibody igg", "anti hcv igg"],
    schemaName: "Hepatitis C Virus (HCV) Antibody IgG",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureHcvAntibodyIgmTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hepatitis c virus (hcv) antibody igm", "hcv antibody igm", "hepatitis c antibody igm", "anti hcv igm"],
    schemaName: "Hepatitis C Virus (HCV) Antibody IgM",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureHbsAgTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Hepatitis B Surface Antigen (HBsAg)", "HBsAg", "HBsAg Test", "Hepatitis B Surface Antigen Test"],
    createName: "Hepatitis B Surface Antigen (HBsAg)",
    createCode: "HBSAG",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "HBsAg, SERUM",
    parameterAliases: ["HBsAg", "Hepatitis B Surface Antigen", "Result"],
    unit: "",
    normalRange: "Reactive / Non Reactive",
  });
}

async function ensureHbsAgQuantitativeTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hbsag quantitative", "quantitative hbsag", "hepatitis b surface antigen quantitative", "hbsag quant"],
    schemaName: "HBsAg Quantitative",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureHepatitisBViralDnaQualitativeTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hepatitis b viral dna qualitative", "hbv dna qualitative", "hepatitis b dna qualitative", "hbv dna pcr qualitative"],
    schemaName: "Hepatitis B Viral DNA Qualitative",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureHepatitisBVirusTreatmentFollowUpTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hepatitis b virus treatment (follow up)", "hepatitis b virus treatment follow up", "hepatitisbvirus treatment(follow", "hepatitisbvirustreatment(follow", "hepatitis b treatment follow up", "hbv treatment follow up", "hbv follow up"],
    schemaName: "Hepatitis B Virus Treatment (Follow Up)",
    sampleType: "Specimen validated for HBV DNA molecular testing",
    placeholderNames: ["result", "findings", "comments", "comment", "remarks"],
  });
}

async function ensureHepatitisProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hepatitisprofile", "hepatitis profile", "viral hepatitis profile", "hepatitis viral screening profile"],
    schemaName: "HepatitisProfile",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureHsv2IggTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["herpes simplex virus- 2 (hsv-2) igg", "herpes simplex virus 2 (hsv-2) igg", "hsv-2 igg", "hsv 2 igg", "hsv2 igg"],
    schemaName: "Herpes Simplex Virus- 2 (HSV-2) IgG",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureHsv2IgmTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["herpes simplex virus- 2 (hsv-2) igm", "herpes simplex virus 2 (hsv-2) igm", "hsv-2 igm", "hsv 2 igm", "hsv2 igm"],
    schemaName: "Herpes Simplex Virus- 2 (HSV-2) IgM",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureHsv1IggTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["herpes simplex virus-1(hsv-1) igg", "herpes simplex virus 1 (hsv-1) igg", "hsv-1 igg", "hsv 1 igg", "hsv1 igg"],
    schemaName: "Herpes Simplex Virus-1(HSV-1) IgG",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureHsv1IgmTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["herpes simplex virus-1(hsv-1) igm", "herpes simplex virus 1 (hsv-1) igm", "hsv-1 igm", "hsv 1 igm", "hsv1 igm"],
    schemaName: "Herpes Simplex Virus-1(HSV-1) IgM",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureImmaturePlateletFractionTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["immature platelet fraction (ipf)", "immature platelet fraction", "ipf"],
    schemaName: "Immature Platelet Fraction (IPF)",
    sampleType: "Whole Blood",
    sampleTypePattern: /^(whole\s*blood|blood|edta\s*whole\s*blood)/i,
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureHistologyBiopsyPerSectionTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["histology biopsy per section", "histologybiopsypersection"],
    schemaName: "Histology Biopsy Per Section",
    sampleType: "Tissue",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureHomocystineBloodTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["homo cystine - blood", "homocystine - blood", "homocysteine - blood"],
    schemaName: "Homo cystine - Blood",
    sampleType: "Blood specimen validated by laboratory",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureHomocystineUrineTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["homo cystine - urine", "homocystine - urine", "homocysteine - urine"],
    schemaName: "Homo cystine - Urine",
    sampleType: "Urine",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureHypertensionProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hypertension profile", "hypertensionprofile", "hypertension workup profile", "hypertensive profile"],
    schemaName: "Hypertension Profile",
    sampleType: "Serum / Plasma",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureAntiHbcIgmTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Hepatitis B Core Antibody (Anti-HBc) IgM", "Hepatitis B Core Antibody (Anti-HBc), IgM", "Anti-HBc IgM", "Anti HBc IgM"],
    createName: "Hepatitis B Core Antibody (Anti-HBc), IgM",
    createCode: "ANTIHBCIGM",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Anti- HBc, IgM, SERUM",
    parameterAliases: ["Anti-HBc IgM", "Anti HBc IgM", "Hepatitis B Core Antibody IgM", "Result"],
    unit: "Index",
    normalRange: "< 1.00",
  });
}

async function ensureHepatitisBProfileTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Hepatitis B Profile", "HBV Profile", "Hepatitis B Viral Profile"],
    createName: "Hepatitis B Profile",
    createCode: "HEPBPROFILE",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Hepatitis B Surface Antigen (HBsAg), Quantitative", aliases: ["HBsAg Quantitative", "HBsAg"], unit: "IU/mL", normalRange: "< 0.05" },
      { name: "Hepatitis B Surface Antibody (Anti-HBs)", aliases: ["Anti-HBs", "HBsAb"], unit: "mIU/mL", normalRange: "< 10.00" },
      { name: "Hepatitis B Core Antibody (Anti- HBc), IgM", aliases: ["Anti-HBc IgM", "Anti HBc IgM"], unit: "Index", normalRange: "< 1.00" },
      { name: "Hepatitis B Core Antibody (Anti- HBc), Total", aliases: ["Anti-HBc Total", "Anti HBc Total"], unit: "Index", normalRange: "< 1.00" },
      { name: "Hepatitis Be Antigen (HBeAg)", aliases: ["HBeAg", "Hepatitis B e Antigen"], unit: "Index", normalRange: "< 1.00" },
      { name: "Hepatitis Be Antibody (Anti-HBe)", aliases: ["Anti-HBe", "HBeAb"], unit: "Index", normalRange: "> 1.00" },
    ],
  });
}

async function ensureMantouxTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Mantoux Test", "Mantoux Test (Tuberculin Skin Test)", "Tuberculin Skin Test"],
    createName: "Mantoux Test (Tuberculin Skin Test)",
    createCode: "MANTOUX",
    category: "Serology",
    sampleType: "Skin",
    turnaroundHours: 48,
    parameters: require('../services/mantoux').fields,
  });
}

async function ensureHiv12ScreeningTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["HIV 1 & 2 Antibodies Screening Test, Serum", "HIV 1 & 2 Antibodies Screening Test", "HIV 1 and 2 Antibodies", "HIV 1/2 Antibodies"],
    createName: "HIV 1 & 2 Antibodies Screening Test, Serum",
    createCode: "HIV12SCREEN",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameters: [
      { name: "Final Result", aliases: ["HIV Final Result"], unit: "", normalRange: "" },
      { name: "Method 1 Index Value", aliases: ["Index Value", "HIV 1 / 2 & P 24 Combo Index"], unit: "Index", normalRange: "< 1.00" },
      { name: "Method 1 Result", aliases: ["Method 1 HIV Result"], unit: "", normalRange: "", entryMode: "calculated", formula: "IF({Method 1 Index Value} >= 1, \"Positive\", \"Negative\")", precision: 0 },
      { name: "Method 2 Result", aliases: ["HIV 1 / 2 by Immunochromatography", "Method 2 HIV Result"], unit: "", normalRange: "" },
      { name: "HIV 1", aliases: ["Method 3 HIV 1"], unit: "", normalRange: "" },
      { name: "HIV 2", aliases: ["Method 3 HIV 2"], unit: "", normalRange: "" },
    ],
  });
}

async function ensureAntiCcpTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Anti Cyclic-Citrullinated-Peptide (Anti CCP)", "Anti CCP", "Anti-CCP", "Cyclic Citrullinated Peptide"],
    createName: "Anti Cyclic-Citrullinated-Peptide (Anti CCP)",
    createCode: "ANTICCP",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "ANTI CCP (CYCLIC CITRULLINATED PEPTIDE), SERUM",
    parameterAliases: ["Anti CCP", "Anti-CCP", "Cyclic Citrullinated Peptide", "Result"],
    unit: "U/mL",
    normalRange: "< 5.00",
  });
}

async function ensureImmunoglobulinIggTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Immunoglobulin IgG", "Immunoglobulin G", "IgG"],
    createName: "Immunoglobulin IgG",
    createCode: "IMMUNOGLOBULINIGG",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "IMMUNOGLOBULIN IgG, SERUM",
    parameterAliases: ["Immunoglobulin G", "IgG", "Result"],
    unit: "mg/dL",
    normalRange: "700.00 - 1600.00",
  });
}

async function ensureImmunoglobulinIgeTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Immunoglobulin IgE", "Immunoglobulin E", "IgE"],
    createName: "Immunoglobulin IgE",
    createCode: "IMMUNOGLOBULINIGE",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "IMMUNOGLOBULIN IgE, SERUM",
    parameterAliases: ["Immunoglobulin E", "IgE", "Result"],
    unit: "kUA/L",
    normalRange: "< 64.00",
  });
}

async function ensureTotalIgeTestConfiguration() {
  // Total IgE is a quantitative screen. It must remain separate from the
  // allergen-specific IgE / RAST formats.
  await ensureSingleParameterTestConfiguration({
    names: ["Total IgE", "Total Immunoglobulin E (IgE)", "Immunoglobulin E, Total"],
    createName: "Total IgE",
    createCode: "TOTALIGE",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Total Immunoglobulin E (IgE)",
    parameterAliases: ["Total IgE", "Immunoglobulin IgE, Serum", "Immunoglobulin E", "IgE", "Result"],
    unit: "kUA/L",
    normalRange: "Laboratory-validated, age- and assay-specific reference interval",
  });
}

async function ensureImmunoglobulinIgmTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Immunoglobulin IgM", "Immunoglobulin M", "IgM"],
    createName: "Immunoglobulin IgM",
    createCode: "IMMUNOGLOBULINIGM",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "IMMUNOGLOBULIN IgM, SERUM",
    parameterAliases: ["Immunoglobulin M", "IgM", "Result"],
    unit: "mg/dL",
    normalRange: "40.00 - 230.00",
  });
}

async function ensureImmunoglobulinIgaTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Immunoglobulin IgA", "Immunoglobulin A", "IgA"],
    createName: "Immunoglobulin IgA",
    createCode: "IMMUNOGLOBULINIGA",
    category: "Immunology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "IMMUNOGLOBULIN IgA, SERUM",
    parameterAliases: ["Immunoglobulin A", "IgA", "Result"],
    unit: "mg/dL",
    normalRange: "70.00 - 400.00",
  });
}

async function ensureImmunoglobulinGAMPanelTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["immunoglobulin (iga) + (igg) + (igm)", "immunoglobulin iga igg igm", "immunoglobulin g a m panel"],
    schemaName: "Immunoglobulin (IgA) + (IgG) + (IgM)",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureImmunoglobulinProfileTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["immunoglobulin profile", "immunoglobulinprofile", "serum immunoglobulin profile", "quantitative immunoglobulin profile"],
    schemaName: "Immunoglobulin Profile",
    sampleType: "Serum",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureIndiaInkPreparationTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["india ink preperation", "india ink preparation", "india ink stain", "india ink"],
    schemaName: "India Ink Preparation",
    sampleType: "CSF",
    placeholderNames: ["result", "findings", "result / findings", "comments", "comment", "remarks"],
  });
}

async function ensureAntiBTitreTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Anti B Titre, IgG", "Anti B Titer, IgG", "Anti-B Titre", "Anti B Titre"],
    createName: "Anti B Titre, IgG",
    createCode: "ANTIBTITRE",
    category: "Immunohematology",
    sampleType: "Serum (2 ml)",
    turnaroundHours: 24,
    parameterName: "ANTI B TITRE, IgG",
    parameterAliases: ["Anti B Titer, IgG", "Anti-B Titre", "Anti B Titre", "Result"],
    unit: "Titre",
    normalRange: "1:1 - 1:256",
  });
}

async function ensureAntiATitreTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Anti A Titre, IgM", "Anti A Titer, IgM", "Anti-A Titre", "Anti A Titre"],
    createName: "Anti A Titre, IgM",
    createCode: "ANTIATITRE",
    category: "Immunohematology",
    sampleType: "Serum (2 ml)",
    turnaroundHours: 24,
    parameterName: "ANTI A TITRE, IgM",
    parameterAliases: ["Anti A Titer, IgM", "Anti-A Titre", "Anti A Titre", "Result"],
    unit: "Titre",
    normalRange: "1:2 - 1:1024",
  });
}

async function ensureDustAllergyTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Dust Allergy", "Allergy, House Dust, IgE", "House Dust Allergy", "Dust Allergy Test"],
    createName: "Dust Allergy",
    createCode: "DUSTALLERGY",
    category: "Immunology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 24,
    parameterName: "ALLERGY, HOUSE DUST, IgE",
    parameterAliases: ["House Dust IgE", "Dust Allergy", "House Dust Allergy", "Result"],
    unit: "kUA/L",
    normalRange: "< 0.35",
  });
}

async function ensureDengueFeverPanelTestConfiguration() {
  await ensureReportTableTestConfiguration({
    names: ["Dengue Fever Panel", "Dengue Panel", "Dengue Fever Antibody Panel"],
    createName: "Dengue Fever Panel",
    createCode: "DENGUEPANEL",
    category: "Serology",
    sampleType: "Serum (2 ml)",
    turnaroundHours: 24,
    parameters: [
      { name: "DENGUE FEVER ANTIBODY, IgG", aliases: ["Dengue IgG", "Dengue Fever Antibody IgG"], unit: "Index", normalRange: "1.80 - 2.20" },
      { name: "DENGUE FEVER ANTIBODY, IgM", aliases: ["Dengue IgM", "Dengue Fever Antibody IgM"], unit: "Index", normalRange: "0.90 - 1.10" },
    ],
  });
}

async function ensureG6PdTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Glucose-6-phosphate dehydrogenase (G-6-PD)", "G-6-PD", "G6PD", "Glucose 6 Phosphate Dehydrogenase"],
    createName: "Glucose-6-phosphate dehydrogenase (G-6-PD)",
    createCode: "G6PD",
    category: "Hematology",
    sampleType: "Whole Blood",
    turnaroundHours: 24,
    parameterName: "G-6-PD, NEWBORN SCREEN, WHOLE BLOOD",
    parameterAliases: ["G-6-PD", "G6PD", "Glucose-6-phosphate dehydrogenase", "Result"],
    unit: "mIU/mL",
    normalRange: "1.50 - 9.30",
  });
}

async function ensureAntiHbsTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Hepatitis B Surface Antibody (Anti-HBs)", "Anti-HBs", "Anti HBs", "HBsAb"],
    createName: "Hepatitis B Surface Antibody (Anti-HBs)",
    createCode: "ANTIHBS",
    category: "Serology",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Anti- HBs, SERUM",
    parameterAliases: ["Anti-HBs", "Anti HBs", "HBsAb", "Result"],
    unit: "mIU/mL",
    normalRange: "< 10.00",
  });
}

async function ensureGangliosideGm1IggTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Ganglioside GM1 Antibody, IgG", "Ganglioside GM1 Antibody IgG", "GM1 Antibody IgG"],
    createName: "Ganglioside GM1 Antibody, IgG",
    createCode: "GANGLIOSIDEGM1IGG",
    category: "Immunology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 120,
    parameterName: "Ganglioside GM1 Antibody IgG",
    parameterAliases: ["Ganglioside GM1 Antibody, IgG", "GM1 Antibody IgG", "Result"],
    unit: "",
    normalRange: "Negative",
  });
}

async function ensureGangliosideGm1IgmTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Ganglioside GM1 Antibody, IgM", "Ganglioside GM1 Antibody IgM", "GM1 Antibody IgM"],
    createName: "Ganglioside GM1 Antibody, IgM",
    createCode: "GANGLIOSIDEGM1IGM",
    category: "Immunology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 120,
    parameterName: "Ganglioside GM1 Antibody IgM",
    parameterAliases: ["Ganglioside GM1 Antibody, IgM", "GM1 Antibody IgM", "Result"],
    unit: "",
    normalRange: "Negative",
  });
}

async function ensureGangliosideGd1aIggTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Ganglioside GD1a Antibody, IgG", "Ganglioside GD1a Antibody IgG", "GD1a Antibody IgG"],
    createName: "Ganglioside GD1a Antibody, IgG",
    createCode: "GANGLIOSIDEGD1AIGG",
    category: "Immunology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 120,
    parameterName: "Ganglioside GD1a Antibody IgG",
    parameterAliases: ["Ganglioside GD1a Antibody, IgG", "GD1a Antibody IgG", "Result"],
    unit: "",
    normalRange: "Negative",
  });
}

async function ensureGangliosideGd1aIgmTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Ganglioside GD1a Antibody, IgM", "Ganglioside GD1a Antibody IgM", "GD1a Antibody IgM"],
    createName: "Ganglioside GD1a Antibody, IgM",
    createCode: "GANGLIOSIDEGD1AIGM",
    category: "Immunology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 120,
    parameterName: "Ganglioside GD1a Antibody IgM",
    parameterAliases: ["Ganglioside GD1a Antibody, IgM", "GD1a Antibody IgM", "Result"],
    unit: "",
    normalRange: "Negative",
  });
}

async function ensureGangliosideGd1bIggTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Ganglioside GD1b Antibody, IgG", "Ganglioside GD1b Antibody IgG", "GD1b Antibody IgG"],
    createName: "Ganglioside GD1b Antibody, IgG",
    createCode: "GANGLIOSIDEGD1BIGG",
    category: "Immunology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 120,
    parameterName: "Ganglioside GD1b Antibody IgG",
    parameterAliases: ["Ganglioside GD1b Antibody, IgG", "GD1b Antibody IgG", "Result"],
    unit: "",
    normalRange: "Negative",
  });
}

async function ensureGangliosideGq1bIggTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Ganglioside GQ1b Antibody, IgG", "Ganglioside GQ1b Antibody IgG", "GQ1b Antibody IgG"],
    createName: "Ganglioside GQ1b Antibody, IgG",
    createCode: "GANGLIOSIDEGQ1BIGG",
    category: "Immunology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 120,
    parameterName: "GANGLIOSIDE GQ1b ANTIBODY, IgG",
    parameterAliases: ["Ganglioside GQ1b Antibody, IgG", "GQ1b Antibody IgG", "Result"],
    unit: "Titre",
    normalRange: "< 1:100",
  });
}

async function ensureAntiHistoneAntibodiesTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Anti-Histone Antibodies", "Anti Histone Antibodies", "Histone Antibodies"],
    createName: "Anti-Histone Antibodies",
    createCode: "ANTIHISTONE",
    category: "Immunology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 24,
    parameterName: "ANTI-HISTONE ANTIBODIES",
    parameterAliases: ["Anti Histone Antibodies", "Histone Antibodies", "Result"],
    unit: "Units",
    normalRange: "< 1.00",
  });
}

async function ensureRibosomePAntibodiesTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Ribosome P Antibodies", "Ribosome P Antibodies, IgG", "Ribosomal P Antibodies"],
    createName: "Ribosome P Antibodies",
    createCode: "RIBOSOMEP",
    category: "Immunology",
    sampleType: "Serum (1 ml)",
    turnaroundHours: 24,
    parameterName: "Ribosome P Antibodies, IgG",
    parameterAliases: ["Ribosome P Antibodies", "Ribosomal P Antibodies", "Result"],
    unit: "U",
    normalRange: "< 1.0",
  });
}

async function ensureVitaminETestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Vitamin E", "Vitamin E (Tocopherol)", "Vitamin E Tocopherol"],
    createName: "Vitamin E (Tocopherol)",
    createCode: "VITE",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 1,
    parameterName: "Vitamin E (Tocopherol)",
    parameterAliases: ["Vitamin E", "Tocopherol"],
    unit: "mg/L",
    normalRange: "5.00 - 18.00",
  });
}

async function ensureVitaminB9TestConfiguration() {
  let vitaminB9Tests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (LOWER(?), LOWER(?), LOWER(?), LOWER(?))
     ORDER BY id ASC`,
    ["Folic Acid", "Folate", "Vitamin B9", "Vitamin B9 (Folic Acid / Folate)"]
  );

  if (!vitaminB9Tests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Vitamin B9 (Folic Acid / Folate)", "VITB9", "Biochemistry", "Serum", 24, buildNow()]
    );
    vitaminB9Tests = [{ id: created.id }];
  }

  const parameters = [
    { name: "Folate, Serum", aliases: ["Folate Serum", "Folic Acid"], unit: "ng/mL", range: "> 5.38" },
    { name: "Folate, RBC", aliases: ["RBC Folate", "Folate RBC"], unit: "ng/mL", range: "280.00 - 791.00" },
  ];

  for (const vitaminB9Test of vitaminB9Tests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["Serum", 24, vitaminB9Test.id]
    );

    for (const [index, definition] of parameters.entries()) {
      let parameter = null;
      for (const parameterName of [definition.name, ...definition.aliases]) {
        parameter = await get(
          `SELECT id FROM test_parameters
           WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           ORDER BY display_order ASC, id ASC LIMIT 1`,
          [vitaminB9Test.id, parameterName]
        );
        if (parameter) break;
      }

      if (!parameter && index === 0) {
        parameter = await get(
          `SELECT id FROM test_parameters
           WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           ORDER BY display_order ASC, id ASC LIMIT 1`,
          [vitaminB9Test.id, "Result"]
        );
      }

      if (parameter) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ?
           WHERE id = ?`,
          [definition.name, definition.unit, definition.range, index + 1, parameter.id]
        );
        continue;
      }

      await run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
         VALUES (?, ?, ?, ?, ?)`,
        [vitaminB9Test.id, definition.name, definition.unit, definition.range, index + 1]
      );
    }
  }
}

async function ensureVitaminKTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Vitamin K", "Vitamin K1", "Vitamin K1 (Phylloquinone)"],
    createName: "Vitamin K",
    createCode: "VITK",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Vitamin K1, Serum",
    parameterAliases: ["Vitamin K", "Vitamin K1", "Phylloquinone"],
    unit: "ng/mL",
    normalRange: "0.20 - 3.20",
  });
}

async function ensureLdlCholesterolTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["LDL - Cholesterol", "LDL Cholesterol", "Low Density Lipoprotein Cholesterol"],
    createName: "LDL Cholesterol",
    createCode: "LDL",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "LDL Cholesterol",
    parameterAliases: ["LDL-C", "Low Density Lipoprotein Cholesterol"],
    unit: "mg/dL",
    normalRange: "< 100.00",
  });
}

async function ensureHdlCholesterolTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["HDL - Cholesterol", "HDL Cholesterol", "High Density Lipoprotein Cholesterol"],
    createName: "HDL Cholesterol",
    createCode: "HDL",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "HDL Cholesterol",
    parameterAliases: ["HDL-C", "High Density Lipoprotein Cholesterol"],
    unit: "mg/dL",
    normalRange: "> 40.00",
  });
}

async function ensureHdlLdlRatioTestConfiguration(db = { all, get, run, transaction }) {
  return ensureBlankReportFormatConfiguration(db, {
    names: ["hdl : ldl", "hdl:ldl", "hdl ldl ratio", "hdl/ldl ratio", "ldl/hdl ratio"],
    schemaName: "HDL : LDL",
    sampleType: "Serum",
    sampleTypePattern: /^(serum|plasma)/i,
  });
}

async function ensureIndirectBilirubinTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Indirect Bilirubin", "Bilirubin, Indirect", "Bilirubin Indirect"],
    createName: "Indirect Bilirubin",
    createCode: "BILIND",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 8,
    parameterName: "Bilirubin, Indirect, Serum",
    parameterAliases: ["Bilirubin Indirect", "Indirect Bilirubin"],
    unit: "mg/dL",
    normalRange: "< 1.10",
  });
}

async function ensureCalciumTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Calcium", "Calcium (Serum)", "Serum Calcium"],
    createName: "Calcium",
    createCode: "CALCIUM",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Calcium, Serum",
    parameterAliases: ["Calcium", "Serum Calcium", "Total Calcium"],
    unit: "mg/dL",
    normalRange: "8.6 - 10.2",
  });
}

async function ensureFerritinTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Ferritin", "Ferritin (Serum)", "Serum Ferritin"],
    createName: "Ferritin",
    createCode: "FERRITIN",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Ferritin, Serum",
    parameterAliases: ["Ferritin", "Serum Ferritin"],
    unit: "ng/mL",
    normalRange: "22.00 - 322.00",
  });
}

async function ensureCPeptideTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["C-Peptide Level", "C-Peptide Fasting", "C Peptide Fasting", "C-Peptide"],
    createName: "C-Peptide Fasting",
    createCode: "CPEPTIDE",
    category: "Hormones",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "C-Peptide Fasting, Serum",
    parameterAliases: ["C-Peptide", "C Peptide", "C-Peptide Level"],
    unit: "ng/mL",
    normalRange: "0.50 - 2.00",
  });
}

async function ensureVldlCholesterolTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["VLDL-Cholesterol", "VLDL Cholesterol", "Very Low Density Lipoprotein Cholesterol"],
    createName: "VLDL Cholesterol",
    createCode: "VLDL",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "VLDL Cholesterol",
    parameterAliases: ["VLDL-C", "Very Low Density Lipoprotein Cholesterol"],
    unit: "mg/dL",
    normalRange: "2.00 - 30.00",
  });
}

async function ensureComprehensiveMetabolicPanelTestConfiguration() {
  let cmpTests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (LOWER(?), LOWER(?), LOWER(?))
     ORDER BY id ASC`,
    ["Comprehensive Metabolic Panel (CMP)", "Comprehensive Metabolic Panel", "CMP"]
  );

  if (!cmpTests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Comprehensive Metabolic Panel (CMP)", "CMP", "Biochemistry", "Serum", 24, buildNow()]
    );
    cmpTests = [{ id: created.id }];
  }

  const parameters = [
    { name: "AST (SGOT)", aliases: ["SGOT / AST"], unit: "U/L", range: "15.00 - 40.00" },
    { name: "ALT (SGPT)", aliases: ["SGPT / ALT"], unit: "U/L", range: "10.00 - 49.00" },
    { name: "Alkaline Phosphatase (ALP)", aliases: ["ALP (Alkaline Phosphatase)", "Alkaline Phosphatase"], unit: "U/L", range: "30.00 - 120.00" },
    { name: "Bilirubin Total", aliases: ["Total Bilirubin"], unit: "mg/dL", range: "0.30 - 1.20" },
    { name: "Total Protein", aliases: [], unit: "g/dL", range: "5.70 - 8.20" },
    { name: "Albumin", aliases: [], unit: "g/dL", range: "3.20 - 4.80" },
    { name: "GFR", aliases: ["eGFR", "Estimated GFR"], unit: "mL/min/1.73 m²", range: "> 60.00" },
    { name: "Glucose, Fasting", aliases: ["Fasting Glucose", "Glucose Fasting"], unit: "mg/dL", range: "70.00 - 99.00" },
    { name: "Sodium", aliases: [], unit: "mmol/L", range: "135.00 - 145.00" },
    { name: "Potassium", aliases: [], unit: "mmol/L", range: "3.50 - 5.00" },
    { name: "Calcium", aliases: ["Calcium, Serum", "Total Calcium"], unit: "mg/dL", range: "8.50 - 10.50" },
    { name: "BUN", aliases: ["Blood Urea Nitrogen"], unit: "mg/dL", range: "7.00 - 20.00" },
    { name: "Creatinine", aliases: [], unit: "mg/dL", range: "0.60 - 1.30" },
  ];

  for (const cmpTest of cmpTests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["Serum", 24, cmpTest.id]
    );

    for (const [index, definition] of parameters.entries()) {
      let parameter = null;
      for (const parameterName of [definition.name, ...definition.aliases]) {
        parameter = await get(
          `SELECT id FROM test_parameters
           WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           ORDER BY display_order ASC, id ASC LIMIT 1`,
          [cmpTest.id, parameterName]
        );
        if (parameter) break;
      }

      if (!parameter && index === 0) {
        parameter = await get(
          `SELECT id FROM test_parameters
           WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           ORDER BY display_order ASC, id ASC LIMIT 1`,
          [cmpTest.id, "Result"]
        );
      }

      if (parameter) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ?
           WHERE id = ?`,
          [definition.name, definition.unit, definition.range, index + 1, parameter.id]
        );
        continue;
      }

      await run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
         VALUES (?, ?, ?, ?, ?)`,
        [cmpTest.id, definition.name, definition.unit, definition.range, index + 1]
      );
    }
  }
}

async function addStandaloneTriglycerides() {
  const { isSerumTriglycerides } = require('../../frontend/scripts/catalogueSearch');
  const candidates = await all(`SELECT t.id, t.name, t.sample_type, t.report_body,
      EXISTS (SELECT 1 FROM test_bundle_items WHERE bundle_test_id = t.id) AS is_bundle
    FROM tests t WHERE lower(t.name) LIKE '%triglyceride%'`);
  const existing = candidates.filter(isSerumTriglycerides);
  // Copy the lab's lipid-profile settings once. Later changes to either test
  // remain independent, including deliberately blank reference intervals.
  const [field] = getFallbackReportParameters({ name: 'Triglycerides' });
  const source = await get(`SELECT p.* FROM test_parameters p JOIN tests t ON t.id = p.test_id
    WHERE t.active = 1 AND t.code = 'LIPID' AND lower(trim(p.parameter_name)) IN ('triglycerides','triglyceride')
    ORDER BY p.display_order, p.id LIMIT 1`);
  const settings = [source ? source.unit : field.unit, source ? source.normal_range : field.normalRange,
    source?.reference_value_customized ?? 0, source?.bold_lower_limit ?? null, source?.bold_upper_limit ?? null];
  await transaction(async () => {
    if (!existing.length) {
      const name = ['Triglycerides', 'Triglycerides (TG)', 'Serum Triglycerides'].find(label =>
        !candidates.some(test => test.name.toLowerCase() === label.toLowerCase()));
      if (!name) return;
      const codes = await all("SELECT upper(code) AS code FROM tests WHERE upper(code) IN ('TG','TRIG')");
      const code = ['TG', 'TRIG'].find(value => !codes.some(row => row.code === value)) || null;
      const created = await run(`INSERT INTO tests(name, code, category, sample_type, price, turnaround_hours, active, created_at)
        VALUES (?, ?, 'Biochemistry', 'Serum', 0, 24, 1, ?)`, [name, code, buildNow()]);
      existing.push({ id: created.id });
    }
    for (const test of existing) {
      if (String(test.report_body || '').trim()) continue;
      const rows = await all('SELECT * FROM test_parameters WHERE test_id = ?', [test.id]);
      if (!rows.length) {
        await run(`INSERT INTO test_parameters(test_id, parameter_name, unit, normal_range,
          reference_value_customized, bold_lower_limit, bold_upper_limit, entry_mode, display_order)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', 1)`, [test.id, field.parameterName, ...settings]);
      } else {
        // Older batch imports supplied only a placeholder named Result.
        const [row] = rows;
        if (rows.length !== 1 || row.parameter_name !== 'Result' || row.unit !== 'N/A' || row.normal_range !== 'N/A'
            || row.reference_value_customized || row.bold_lower_limit != null || row.bold_upper_limit != null
            || row.entry_mode !== 'manual') continue;
        // Reopening an older result matches its saved parameter by name.
        const used = await get(`SELECT 1 FROM visit_tests vt JOIN results r ON r.visit_test_id = vt.id
          WHERE vt.test_id = ? AND r.parameter_name = 'Result' COLLATE NOCASE LIMIT 1`, [test.id]);
        await run(`UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?,
          reference_value_customized = ?, bold_lower_limit = ?, bold_upper_limit = ? WHERE id = ?`,
          [used ? row.parameter_name : field.parameterName, ...settings, row.id]);
      }
    }
  });
}

async function addSerumElectrolytePanel(code) {
  const { sodiumPotassiumNames, isSerumSodiumPotassium } = require('../../frontend/scripts/catalogueSearch');
  const pair = code === 'NAK';
  const existing = await all(`SELECT name, code, sample_type,
    EXISTS (SELECT 1 FROM test_bundle_items WHERE bundle_test_id = tests.id) AS is_bundle FROM tests`);
  const compact = text => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  let name = 'Na, K & Cl (Sodium, Potassium & Chloride)';
  if (pair) {
    if (existing.some(isSerumSodiumPotassium)) return;
    name = sodiumPotassiumNames.find(label => !existing.some(test => compact(test.name) === compact(label)));
    if (!name) return;
    // A local code can already belong to a different assay. Never add fields to it.
    if (existing.some(test => compact(test.code) === 'nak')) code = null;
  } else if (existing.some(test => compact(test.code) === 'nakcl' ||
      ['nakcl', compact(name), 'sodiumpotassiumchloride'].includes(compact(test.name)))) return;

  // Prefer the lab's Na/K/Cl settings for the pair. Each panel stays independently editable.
  const source = await all(`SELECT p.* FROM test_parameters p JOIN tests t ON t.id = p.test_id
    WHERE t.active = 1 AND (lower(t.name) IN ('electrolytes','serum electrolytes','electrolyte profile')
      OR (? AND upper(t.code) = 'NAKCL' AND lower(t.sample_type) IN ('serum','plasma','blood')))
    ORDER BY CASE WHEN upper(t.code) = 'NAKCL' THEN 0 ELSE 1 END, t.id, p.display_order, p.id`, [Number(pair)]);
  await transaction(async () => {
    const created = await run(`INSERT INTO tests(name,code,category,sample_type,price,turnaround_hours,active,created_at)
      VALUES (?,?,'Biochemistry','Serum',0,24,1,?)`, [name, code, buildNow()]);
    for (const [index,field] of getFallbackReportParameters({name,code}).entries()) {
      const original = source.find(row => compact(row.parameter_name) === compact(field.parameterName));
      const limits = original ? {lower:original.bold_lower_limit, upper:original.bold_upper_limit}
        : parseSimpleReferenceLimits(field.normalRange);
      await run(`INSERT INTO test_parameters(test_id,parameter_name,unit,normal_range,reference_value_customized,
        bold_lower_limit,bold_upper_limit,entry_mode,display_order) VALUES (?,?,?,?,?,?,?,'manual',?)`,
        [created.id,field.parameterName,original ? original.unit : field.unit,original ? original.normal_range : field.normalRange,
          original?.reference_value_customized ?? 0,limits?.lower,limits?.upper,index+1]);
    }
  });
}

async function ensureElectrolyteProfileTestConfiguration() {
  let electrolyteTests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (LOWER(?), LOWER(?), LOWER(?))
     ORDER BY id ASC`,
    ["Electrolyte Profile", "Electrolytes", "Serum Electrolytes"]
  );

  if (!electrolyteTests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Electrolytes", "ELECTROLYTES", "Biochemistry", "Serum", 24, buildNow()]
    );
    electrolyteTests = [{ id: created.id }];
  }

  const parameters = [
    ...getFallbackReportParameters({code:'NAKCL'}).map(field => ({
      name: field.parameterName, unit: field.unit, range: field.normalRange,
    })),
    { name: "Bicarbonate", unit: "mEq/L", range: "22.00 - 28.00" },
    { name: "Calcium", unit: "mg/dL", range: "8.6 - 10.2" },
    { name: "Magnesium", unit: "mg/dL", range: "1.8 - 2.3" },
  ];

  for (const electrolyteTest of electrolyteTests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["Serum", 24, electrolyteTest.id]
    );

    for (const [index, definition] of parameters.entries()) {
      let parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [electrolyteTest.id, definition.name]
      );

      if (!parameter && index === 0) {
        parameter = await get(
          `SELECT id FROM test_parameters
           WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           ORDER BY display_order ASC, id ASC LIMIT 1`,
          [electrolyteTest.id, "Result"]
        );
      }

      if (parameter) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ?
           WHERE id = ?`,
          [definition.name, definition.unit, definition.range, index + 1, parameter.id]
        );
        continue;
      }

      await run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
         VALUES (?, ?, ?, ?, ?)`,
        [electrolyteTest.id, definition.name, definition.unit, definition.range, index + 1]
      );
    }
  }
}

async function ensurePotassiumTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Potassium(Serum)", "Potassium (Serum)", "Potassium, Serum", "Serum Potassium"],
    createName: "Potassium (Serum)",
    createCode: "POTASSIUM",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Potassium, Serum",
    parameterAliases: ["Potassium", "Serum Potassium"],
    unit: "mEq/L",
    normalRange: "3.5 - 5.2",
  });
}

async function ensureAstSgotTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["SGOT / AST", "AST (SGOT)", "Aspartate Aminotransferase (AST) - SGOT"],
    createName: "SGOT / AST",
    createCode: "AST",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "AST (SGOT), Serum",
    parameterAliases: ["AST (SGOT)", "SGOT", "AST"],
    unit: "U/L",
    normalRange: "10.00 - 40.00",
  });
}

async function ensureGlobulinTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Globulin", "Globulin (Serum)", "Serum Globulin"],
    createName: "Globulin",
    createCode: "GLOBULIN",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Globulin, Serum",
    parameterAliases: ["Globulin", "Serum Globulin"],
    unit: "g/dL",
    normalRange: "2.00 - 3.50",
  });
}

async function ensureAlbuminTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Albumin", "Albumin (Serum)", "Serum Albumin"],
    createName: "Albumin",
    createCode: "ALBUMIN",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Albumin, Serum",
    parameterAliases: ["Albumin", "Serum Albumin"],
    unit: "g/dL",
    normalRange: "3.40 - 5.40",
  });
}

async function ensureBunTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["BUN (Blood Urea Nitrogen)", "Blood Urea Nitrogen (BUN)", "BUN"],
    createName: "BUN (Blood Urea Nitrogen)",
    createCode: "BUN",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Blood Urea Nitrogen (BUN)",
    parameterAliases: ["BUN", "Blood Urea Nitrogen", "Urea Nitrogen"],
    unit: "mg/dL",
    normalRange: "7.00 - 20.00",
  });
}

async function ensureSerumUreaTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Urea", "Urea (Serum)", "Serum Urea", "Blood Urea"],
    createName: "Urea",
    createCode: "UREA",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Urea, Serum",
    parameterAliases: ["Urea", "Serum Urea", "Blood Urea"],
    unit: "mg/dL",
    normalRange: "13.00 - 43.00",
  });
}

async function ensureCtScanBrainBillingService() {
  const canonicalName = "CT Scan of Brain";
  const aliases = [canonicalName, "CT Scan Brain"];
  const placeholders = aliases.map(() => "LOWER(?)").join(", ");
  const matches = await all(
    `SELECT id, name FROM tests WHERE LOWER(name) IN (${placeholders}) ORDER BY id ASC`,
    aliases
  );

  if (!matches.length) {
    await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      [canonicalName, "CT-BRAIN", "CT Scan", "Imaging", 1600, 24, buildNow()]
    );
    return;
  }

  // Earlier imports used “CT Scan Brain”. Keep that same catalogue record,
  // price, and history, but present it under the requested standard name.
  await run(
    `UPDATE tests
     SET name = ?, category = ?, sample_type = ?, active = 1
     WHERE id = ?`,
    [canonicalName, "CT Scan", "Imaging", matches[0].id]
  );
}

// These are reporting/billing services rather than pathology templates. They
// intentionally have no laboratory parameters: the USG technician prepares
// their typed report in the diagnostic-report workspace.
async function ensureUltrasoundCatalogueTests() {
  const studies = [
    { name: "USG W/A (Whole Abdomen)", code: "USG-WA", aliases: ["USG Whole Abdomen", "USG W/A", "USG Abdomen", "Whole Abdomen USG"] },
    { name: "USG U/A (Upper Abdomen)", code: "USG-UA", aliases: ["USG Upper Abdomen", "USG U/A", "Upper Abdomen USG"] },
    { name: "USG L/A (Lower Abdomen)", code: "USG-LA", aliases: ["USG Lower Abdomen", "USG L/A", "Lower Abdomen USG"] },
    { name: "USG KUB (Kidneys, Ureters & Bladder)", code: "USG-KUB", aliases: ["USG KUB", "KUB Ultrasound", "USG Kidney Ureter Bladder"] },
    { name: "USG Pelvis (Pelvic Ultrasound)", code: "USG-PELVIS", aliases: ["USG Pelvis", "Pelvic Ultrasound", "USG Pelvic Scan"] },
    { name: "TVS (Transvaginal Sonography)", code: "TVS", aliases: ["TVS", "Transvaginal Sonography", "Trans Vaginal Sonography", "Transvaginal Ultrasound"] },
    { name: "TVS Follicular Study (Follicular Monitoring)", code: "TVS-FOLLICULAR", aliases: ["TVS Follicular Study", "Follicular Study", "Follicular Monitoring", "USG Follicular Study"] },
    { name: "USG Obstetric Scan", code: "USG-OBS", aliases: ["USG Obstetric", "Obstetric Ultrasound", "Pregnancy Ultrasound", "USG Pregnancy Scan"] },
    { name: "USG NT Scan (Nuchal Translucency)", code: "USG-NT", aliases: ["USG NT Scan", "Nuchal Translucency Scan", "NT Scan"] },
    { name: "USG Anomaly Scan", code: "USG-ANOMALY", aliases: ["Anomaly Scan", "USG Anomaly"] },
    { name: "USG Growth Scan", code: "USG-GROWTH", aliases: ["Growth Scan", "USG Growth"] },
    { name: "USG BPP (Biophysical Profile)", code: "USG-BPP", aliases: ["USG BPP", "Biophysical Profile", "Biophysical Profile Scan"] },
  ];

  for (const study of studies) {
    const names = [study.name, ...study.aliases];
    const namePlaceholders = names.map(() => "LOWER(?)").join(", ");
    // A previous launch may have expanded an older alias alongside the
    // standard study. Never rename the alias over an existing catalogue name.
    const existing = await get(
      `SELECT id, name, code
       FROM tests
       WHERE LOWER(TRIM(COALESCE(name, ''))) IN (${namePlaceholders})
          OR LOWER(TRIM(COALESCE(code, ''))) = LOWER(?)
       ORDER BY (name = ?) DESC, id ASC
       LIMIT 1`,
      [...names, study.code, study.name]
    );

    if (existing) {
      // Preserve the laboratory's chosen price and existing code, while
      // making the service visible to the USG queue and clearly named in the
      // catalogue.
      await run(
        `UPDATE tests
         SET name = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1
         WHERE id = ?`,
        [study.name, "Radiology", "Imaging", 24, existing.id]
      );
      continue;
    }

    await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      [study.name, study.code, "Radiology", "Imaging", 24, buildNow()]
    );
  }
}

async function addEcgAndXrayTests() {
  const normalize = value => value.toLowerCase().replace(/[- ]/g, '');
  for (const [name, code, category, sample, alias] of [
    ['ECG (Electrocardiogram)', 'ECG', 'Cardiology', 'ECG', 'electrocardiogram'],
    ['X-Ray', 'XRAY', 'X-Ray', 'Imaging', 'digitalxray'],
  ]) {
    await run(`INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
      SELECT ?, ?, ?, ?, 0, 24, 1, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM tests
        WHERE LOWER(REPLACE(REPLACE(code, '-', ''), ' ', '')) = ?
           OR LOWER(REPLACE(REPLACE(name, '-', ''), ' ', '')) IN (?, ?, ?)
      )`, [name, code, category, sample, buildNow(), normalize(code), normalize(code), alias, normalize(name)]);
  }
}

async function ensureSodiumTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Sodium (Serum)", "Sodium, Serum", "Serum Sodium", "Sodium"],
    createName: "Sodium (Serum)",
    createCode: "SODIUM",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Sodium, Serum",
    parameterAliases: ["Sodium", "Serum Sodium"],
    unit: "mEq/L",
    normalRange: "136.00 - 145.00",
  });
}

async function ensureIronTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Iron", "Iron (Serum)", "Serum Iron"],
    createName: "Iron",
    createCode: "IRON",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Iron, Serum",
    parameterAliases: ["Iron", "Serum Iron"],
    unit: "mcg/dL",
    normalRange: "50.00 - 170.00",
  });
}

async function ensureLacticAcidTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Lactic Acid (Lactate)", "Lactic Acid", "Lactate", "Lactate (Plasma)"],
    createName: "Lactic Acid (Lactate)",
    createCode: "LACTATE",
    category: "Biochemistry",
    sampleType: "Plasma",
    turnaroundHours: 24,
    parameterName: "Lactate, Plasma",
    parameterAliases: ["Lactic Acid", "Lactate"],
    unit: "mg/dL",
    normalRange: "4.5 - 19.8",
  });
}

async function ensureMagnesiumTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Magnesium", "Magnesium (Serum)", "Serum Magnesium"],
    createName: "Magnesium",
    createCode: "MAGNESIUM",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Magnesium, Serum",
    parameterAliases: ["Magnesium", "Serum Magnesium"],
    unit: "mg/dL",
    normalRange: "1.70 - 2.20",
  });
}

async function ensureLipaseTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Lipase", "Lipase (Serum)", "Serum Lipase"],
    createName: "Lipase",
    createCode: "LIPASE",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Lipase, Serum",
    parameterAliases: ["Lipase", "Serum Lipase"],
    unit: "U/L",
    normalRange: "< 67.00",
  });
}

async function ensureAmylaseTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Amylase", "Amylase (Serum)", "Serum Amylase"],
    createName: "Amylase",
    createCode: "AMYLASE",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Amylase, Serum",
    parameterAliases: ["Amylase", "Serum Amylase"],
    unit: "U/L",
    normalRange: "28.00 - 100.00",
  });
}

async function ensureGgtTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Gamma Glutamyl Transferase (GGT)", "Gamma-Glutamyl Transferase (GGT)", "GGT", "GGTP", "Gamma Glutamyl Transferase"],
    createName: "Gamma Glutamyl Transferase (GGT)",
    createCode: "GGT",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Gamma-Glutamyl Transferase (GGT), Serum",
    parameterAliases: ["GGT", "GGTP", "Gamma Glutamyl Transferase"],
    unit: "U/L",
    normalRange: "12.00 - 18.00",
  });
}

async function ensureGgtGammaGtTestConfiguration(db = { all, get, run, transaction }) {
  const tests = await db.all("SELECT id, sample_type, report_body FROM tests WHERE LOWER(name) IN ('ggt (gamma gt)', 'ggt gamma gt', 'gamma gt')");
  const fields = getFallbackReportParameters({ name: "GGT (Gamma GT)" });
  const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const test of tests) {
    if (String(test.report_body || "").trim()) continue;
    if (await db.get("SELECT 1 AS used FROM visit_tests WHERE test_id = ? LIMIT 1", [test.id])) continue;
    if (await db.get("SELECT 1 AS linked FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ? LIMIT 1", [test.id, test.id])) continue;
    const parameters = await db.all("SELECT id, parameter_name, unit, normal_range, entry_mode, calculation_formula FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC", [test.id]);
    const placeholder = parameters.length <= 2 && parameters.every((parameter) => ["result", "resultfindings", "comments", "comment", "remarks"].includes(normalize(parameter.parameter_name)) && !String(parameter.unit || "").trim() && !String(parameter.normal_range || "").trim() && !String(parameter.calculation_formula || "").trim() && (!parameter.entry_mode || parameter.entry_mode === "manual"));
    if (parameters.length && !placeholder) continue;
    await db.transaction(async () => {
      if (!String(test.sample_type || "").trim()) await db.run("UPDATE tests SET sample_type = ? WHERE id = ?", ["Serum", test.id]);
      for (const [index, field] of fields.entries()) {
        const existing = parameters[index];
        if (existing) await db.run("UPDATE test_parameters SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = 'manual', calculation_formula = NULL, calculation_precision = NULL, display_order = ? WHERE id = ?", [field.parameterName, field.unit || "", field.normalRange || "", index + 1, existing.id]);
        else await db.run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, ?, 'manual', ?)", [test.id, field.parameterName, field.unit || "", field.normalRange || "", index + 1]);
      }
    });
  }
}

async function ensureChlorideTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Chloride (Serum)", "Chloride, Serum", "Serum Chloride", "Chloride"],
    createName: "Chloride (Serum)",
    createCode: "CHLORIDE",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Chloride, Serum",
    parameterAliases: ["Chloride", "Serum Chloride"],
    unit: "mEq/L",
    normalRange: "98.00 - 107.00",
  });
}

async function ensureCreatinineTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Creatinine", "Creatinine (Serum)", "Serum Creatinine"],
    createName: "Creatinine (Serum)",
    createCode: "CREATININE",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Creatinine, Serum",
    parameterAliases: ["Creatinine", "Serum Creatinine"],
    unit: "mg/dL",
    normalRange: "0.55 - 1.02",
  });
}

async function ensureIonizedCalciumTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Ionized Calcium (iCalcium)", "iCalcium", "Ionized Calcium", "Calcium, Ionized"],
    createName: "Ionized Calcium (iCalcium)",
    createCode: "ICALCIUM",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "iCalcium, Serum",
    parameterAliases: ["Ionized Calcium", "Calcium, Ionized", "iCalcium", "Serum iCalcium"],
    unit: "mmol/L",
    normalRange: "1.16 - 1.32",
  });
}

async function ensureFlecainideTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Flecainide", "Flecainide (Serum)", "Serum Flecainide"],
    createName: "Flecainide",
    createCode: "FLECAINIDE",
    category: "Therapeutic Drug Monitoring",
    sampleType: "Serum",
    turnaroundHours: 48,
    parameterName: "Flecainide",
    parameterAliases: ["Flecainide, Serum", "Serum Flecainide"],
    unit: "µg/mL",
    normalRange: "0.2 - 1.0",
  });
}

async function ensurePhenobarbitalTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Phenobarbital", "Phenobarbitone", "Phenobarbitole", "Phenobarbital (Serum)", "Phenobarbitone (Serum)", "Phenobarbitole (Serum)"],
    createName: "Phenobarbital",
    createCode: "PHENOBARBITAL",
    category: "Therapeutic Drug Monitoring",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Phenobarbitone",
    parameterAliases: ["Phenobarbital", "Phenobarbitone", "Phenobarbitole", "Phenobarbitone, Serum", "Phenobarbitole, Serum", "Phenobarbital, Serum"],
    unit: "µg/mL",
    normalRange: "15.00 - 40.00",
  });
}

async function ensureKetoneBodyTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Ketone Body (Beta Hydroxybutyrate)", "Ketone Body", "Beta Hydroxybutyrate", "Beta-Hydroxybutyrate"],
    createName: "Ketone Body (Beta Hydroxybutyrate)",
    createCode: "KETONE_BODY",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Ketone Body (Beta Hydroxybutyrate), Serum",
    parameterAliases: ["Beta Hydroxybutyrate", "Beta-Hydroxybutyrate", "Ketone Body"],
    unit: "mmol/L",
    normalRange: "0.02 - 0.27",
  });
}

async function ensureUricAcidTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Uric Acid", "Uric Acid (Serum)", "Serum Uric Acid"],
    createName: "Uric Acid",
    createCode: "URIC_ACID",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Uric Acid, Serum",
    parameterAliases: ["Uric Acid", "Serum Uric Acid"],
    unit: "mg/dL",
    normalRange: "3.50 - 7.20",
  });
}

async function ensureTibcTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Total Iron Binding Capacity (TIBC)", "TIBC (Total Iron Binding Capacity)", "TIBC"],
    createName: "Total Iron Binding Capacity (TIBC)",
    createCode: "TIBC",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 24,
    parameterName: "Total Iron Binding Capacity (TIBC)",
    parameterAliases: ["TIBC", "Total Iron Binding Capacity"],
    unit: "mcg/dL",
    normalRange: "250.00 - 450.00",
  });
}

async function ensureSerumOsmolalityTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Serum Osmolality", "Osmolality, Serum", "Osmolality (Serum)"],
    createName: "Serum Osmolality",
    createCode: "OSMOLALITY",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 4,
    parameterName: "Osmolality",
    parameterAliases: ["Serum Osmolality", "Osmolality, Serum"],
    unit: "mOsm/kgH2O",
    normalRange: "278.00 - 298.00",
  });
}

async function ensureCreatinine24HourUrineTestConfiguration() {
  let tests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (LOWER(?), LOWER(?), LOWER(?), LOWER(?))
     ORDER BY id ASC`,
    [
      "Creatinine (24 hrs. urine)",
      "Creatinine, 24-Hour Urine",
      "Creatinine 24 Hour Urine",
      "Creatinine, 24 Hour Urine",
    ]
  );

  if (!tests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Creatinine, 24-Hour Urine", "CREATININE_24H_URINE", "Chemistry", "Urine", 24, buildNow()]
    );
    tests = [{ id: created.id }];
  }

  const parameters = [
    { name: "Creatinine, 24 Hour", unit: "mg/kg/day", range: "14.00 - 26.00" },
    { name: "Total Urine Volume", unit: "mL/day", range: "800.00 - 1800.00" },
    { name: "Body Weight", unit: "kg", range: "" },
  ];

  for (const test of tests) {
    await run(
      "UPDATE tests SET category = ?, sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["Chemistry", "Urine", 24, test.id]
    );

    for (const [index, definition] of parameters.entries()) {
      let parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [test.id, definition.name]
      );

      if (!parameter && index === 0) {
        parameter = await get(
          `SELECT id FROM test_parameters
           WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           ORDER BY display_order ASC, id ASC LIMIT 1`,
          [test.id, "Result"]
        );
      }

      if (parameter) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ?
           WHERE id = ?`,
          [definition.name, definition.unit, definition.range, index + 1, parameter.id]
        );
        continue;
      }

      await run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
         VALUES (?, ?, ?, ?, ?)`,
        [test.id, definition.name, definition.unit, definition.range, index + 1]
      );
    }
  }

}

async function ensureArterialBloodGasTestConfiguration() {
  let tests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (LOWER(?), LOWER(?), LOWER(?), LOWER(?))
     ORDER BY id ASC`,
    [
      "Blood Gas Analysis, Arterial",
      "Arterial Blood Gas Analysis",
      "Arterial Blood Gas",
      "ABG",
    ]
  );

  if (!tests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Blood Gas Analysis, Arterial", "ABG", "Biochemistry", "Arterial Blood", 4, buildNow()]
    );
    tests = [{ id: created.id }];
  }

  const parameters = [
    { name: "pH", aliases: ["pH", "PH", "Result"], unit: "", range: "7.35 - 7.45" },
    { name: "PCO2", aliases: ["PCO2", "pCO2", "PCO₂"], unit: "mmHg", range: "35.00 - 45.00" },
    { name: "Bicarbonate (HCO3)", aliases: ["Bicarbonate (HCO3)", "BICARBONATE (HCO3)", "HCO3"], unit: "mEq/L", range: "21.00 - 28.00" },
    { name: "Total CO2 Contents (TCO2)", aliases: ["Total CO2 Contents (TCO2)", "TOTAL CO2 CONTENTS (TCO2)", "TCO2"], unit: "mmol/L", range: "23.00 - 27.00" },
    { name: "Standard Bicarbonate (SBC)", aliases: ["Standard Bicarbonate (SBC)", "STANDARD BICARBONATE (SBC)", "SBC"], unit: "mEq/L", range: "22.00 - 26.00" },
    { name: "Base Excess", aliases: ["Base Excess", "BASE EXCESS"], unit: "mEq/L", range: "-2.00 - 3.00" },
    { name: "PO2", aliases: ["PO2", "pO2", "PO₂"], unit: "mmHg", range: "83.00 - 108.00" },
    { name: "Oxygen Saturation Capacity", aliases: ["Oxygen Saturation Capacity", "OXYGEN SATURATION CAPACITY", "Oxygen Saturation"], unit: "%", range: "95.00 - 98.00" },
    { name: "Base Excess - Extracellular Fluid", aliases: ["Base Excess - Extracellular Fluid", "BASE EXCESS - EXTRACELLULAR FLUID", "Base Excess ECF"], unit: "mEq/L", range: "<0.02" },
    { name: "Hemoglobin", aliases: ["Hemoglobin", "HEMOGLOBIN", "Hb"], unit: "g/dL", range: "13.00 - 18.00" },
  ];

  for (const test of tests) {
    await run(
      "UPDATE tests SET category = ?, sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["Biochemistry", "Arterial Blood", 4, test.id]
    );

    for (const [index, definition] of parameters.entries()) {
      const placeholders = definition.aliases.map(() => "LOWER(?)").join(", ");
      const parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) IN (${placeholders})
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [test.id, ...definition.aliases]
      );

      if (parameter) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ?
           WHERE id = ?`,
          [definition.name, definition.unit, definition.range, index + 1, parameter.id]
        );
        continue;
      }

      await run(
        `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
         VALUES (?, ?, ?, ?, ?)`,
        [test.id, definition.name, definition.unit, definition.range, index + 1]
      );
    }
  }
}

async function ensureManganeseBloodTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Manganese, Blood", "Manganese Blood", "Blood Manganese"],
    createName: "Manganese, Blood",
    createCode: "MANGANESE",
    category: "Biochemistry",
    sampleType: "Blood",
    turnaroundHours: 24,
    parameterName: "Manganese",
    parameterAliases: ["Blood Manganese"],
    unit: "µg/L",
    normalRange: "4.20 - 16.50",
  });
}

async function ensureSeleniumSerumTestConfiguration() {
  await ensureSingleParameterTestConfiguration({
    names: ["Selenium, Serum", "Serum Selenium", "Selenium"],
    createName: "Selenium, Serum",
    createCode: "SELENIUM",
    category: "Biochemistry",
    sampleType: "Serum",
    turnaroundHours: 4,
    parameterName: "Selenium",
    parameterAliases: ["Serum Selenium"],
    unit: "µg/L",
    normalRange: "23.00 - 190.00",
  });
}

async function ensureCbcParameters(testId, parameters) {
  for (const [index, parameter] of parameters.entries()) {
    const existing = await get(
      "SELECT id FROM test_parameters WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)",
      [testId, parameter.parameterName]
    );
    if (existing) continue;

    await run(
      `INSERT INTO test_parameters (
         test_id, parameter_name, unit, normal_range,
         entry_mode, calculation_formula, calculation_precision, display_order
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        testId,
        parameter.parameterName,
        parameter.unit,
        parameter.normalRange,
        parameter.entryMode === "calculated" ? "calculated" : "manual",
        parameter.entryMode === "calculated" ? (parameter.formula || null) : null,
        Number.isInteger(parameter.precision) ? parameter.precision : 2,
        index + 1,
      ]
    );
  }
}

async function applyOneTimeMigration(name, work) {
  const applied = await get("SELECT name FROM app_migrations WHERE name = ?", [name]);
  if (applied) return;

  await work();
  await run("INSERT INTO app_migrations (name) VALUES (?)", [name]);
}

async function seedNumericBoldLimits() {
  const rows = await all('SELECT id, normal_range FROM test_parameters WHERE bold_lower_limit IS NULL AND bold_upper_limit IS NULL');
  await transaction(async () => {
    for (const row of rows) {
      const limits = parseSimpleReferenceLimits(row.normal_range);
      if (limits) await run('UPDATE test_parameters SET bold_lower_limit = ?, bold_upper_limit = ? WHERE id = ? AND bold_lower_limit IS NULL AND bold_upper_limit IS NULL', [limits.lower, limits.upper, row.id]);
    }
  });
}

// SQLite treats an empty string as a real value in a UNIQUE column, unlike
// NULL. Older catalogue edits could therefore leave one blank code that
// blocked another uncoded test from being saved. Keep uncoded tests as NULL.
async function normalizeBlankTestCodes() {
  await run("UPDATE tests SET code = NULL WHERE TRIM(COALESCE(code, '')) = ''");
}

// Earlier versions assigned every booked test to the account that registered
// the patient. A blood test booked by a USG technician was therefore hidden
// from the blood technician. Repair only unfinished pathology tests.
async function repairMisroutedPendingPathologyTests() {
  const bloodTechnicians = await all(
    "SELECT id FROM users WHERE role = ? AND active = 1 ORDER BY id ASC",
    [ROLES.BLOOD_SAMPLE_TECHNICIAN]
  );
  const defaultAssignee = bloodTechnicians[0]?.id || null;
  const rows = await all(
    `SELECT vt.id, t.name, t.category, u.role AS assigned_role
       FROM visit_tests vt
       JOIN tests t ON t.id = vt.test_id
       LEFT JOIN users u ON u.id = vt.assigned_to
      WHERE COALESCE(vt.status, 'pending') NOT IN ('reported', 'finalized')
        AND COALESCE(vt.is_outside, 0) = 0`
  );

  for (const row of rows) {
    if (getTestDepartmentRole(row) !== ROLES.BLOOD_SAMPLE_TECHNICIAN) continue;
    if (row.assigned_role === ROLES.BLOOD_SAMPLE_TECHNICIAN) continue;
    await run("UPDATE visit_tests SET assigned_to = ? WHERE id = ?", [defaultAssignee, row.id]);
  }
}

function normalizeCatalogueDisplayName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function abbreviationFirstCatalogueName(name) {
  const value = String(name || "").trim();
  const match = value.match(/^(.+?)\s*\(([A-Za-z0-9 .+\-/]+)\)\s*(.*)$/);
  if (!match) return value;
  const [, leadingName, abbreviation, trailingName] = match;
  const upperOrNumeric = (abbreviation.match(/[A-Z0-9]/g) || []).length;
  const isShortAbbreviation = abbreviation.length <= 14 && !/\s/.test(abbreviation) && upperOrNumeric >= 2;
  const fullName = `${leadingName.trim()} ${trailingName.trim()}`
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!isShortAbbreviation || !fullName) return value;
  return `${abbreviation.trim()} (${fullName})`;
}

// The original catalogue was imported from a manually transcribed list.  Its
// display labels occasionally lost spaces or had an obvious transcription
// error (for example, "Coppe" instead of "Copper").  This is deliberately a
// title-only migration: test IDs, prices, codes, parameters, report bodies,
// bundle links, and historic visit data are never touched.
const CATALOGUE_DISPLAY_NAME_OVERRIDES = new Map([
  ["afbcultureandsensitivity", "AFB Culture & Sensitivity"],
  ["antenatalprofile", "Antenatal Profile"],
  ["coppe24hrsurine", "Copper (24 hrs. urine)"],
  ["bodyfluidesforproein", "Body Fluids for Protein"],
  ["anemiacomprehenssiveprofilefd", "Anemia Comprehensive Profile"],
  ["anfantinuclearfactorqualitative", "ANF (Anti Nuclear Factor) Qualitative"],
  ["anfantinuclearfactorquantitative", "ANF (Anti Nuclear Factor) Quantitative"],
  ["anfantinudearfactorqualitative", "ANF (Anti Nuclear Factor) Qualitative"],
  ["anfantinudearfactorquantitative", "ANF (Anti Nuclear Factor) Quantitative"],
  ["cftcompletefixsationtest", "Complete Fixation Test"],
  ["cmvcytomegalovirusigmigg", "CMV (Cytomegalovirus) IgM & IgG"],
  ["complimentfixsationtest", "Complement Fixation Test"],
  ["calsitonin", "Calcitonin"],
  ["cysticircosisantibodytaeniasolium", "Cysticercosis Antibody / Taenia solium"],
  ["peritonialfluidchloride", "Peritoneal Fluid Chloride"],
  ["peritonialfluidgramstain", "Peritoneal Fluid Gram Stain"],
  ["peritonialfluidldh", "Peritoneal Fluid LDH"],
  ["peritonialfluidprotein", "Peritoneal Fluid Protein"],
  ["peritonialfluidsugar", "Peritoneal Fluid Sugar"],
  ["peritonialfluidforspecificgravity", "Peritoneal Fluid for Specific Gravity"],
  ["unineacetone", "Urine Acetone"],
  ["unnepregnancytest", "Urine Pregnancy Test"],
  ["unneproteinalbumin", "Urine Protein / Albumin"],
  ["unnesugar", "Urine Sugar"],
  ["fnacsubcutaneusswelling", "FNAC Subcutaneous Swelling"],
  ["fnacsupradavicularlymph", "FNAC Supraclavicular Lymph"],
  ["hepatitisbprofile", "Hepatitis B Profile"],
  ["hevtotalggigm", "HEV Total (IgG + IgM)"],
  ["jsgguidedbiopsy", "USG Guided Biopsy"],
  ["lipoprotein", "Lipoprotein"],
  ["lupusanticoagulent", "Lupus Anticoagulant"],
  ["mensturualbloodfortbpcr", "Menstrual Blood for TB PCR"],
  ["premarmiageprofile", "Pre-Marriage Profile"],
  ["swabculturesensitivityforanysiteswab", "Swab Culture & Sensitivity for Any Site Swab"],
  ["throatswabculturei", "Throat Swab Culture"],
  ["urineredusingsubstence", "Urine Reducing Substance"],
  ["urnineredusingsubstance", "Urine Reducing Substance"],
]);

async function getCanonicalImportedCatalogueNames() {
  const batchFiles = (await fs.readdir(__dirname))
    .filter((file) => /^import_batch_\d+\.js$/i.test(file))
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
  const names = [];

  for (const batchFile of batchFiles) {
    const source = await fs.readFile(path.join(__dirname, batchFile), "utf8");
    for (const match of source.matchAll(/name:\s*"([^"]+)"/g)) {
      names.push(match[1]);
    }
  }

  return names;
}

async function normalizeImportedCatalogueDisplayNames() {
  const canonicalNames = await getCanonicalImportedCatalogueNames();
  const canonicalByNormalizedName = new Map();

  for (const name of canonicalNames) {
    const normalized = normalizeCatalogueDisplayName(name);
    if (normalized && !canonicalByNormalizedName.has(normalized)) {
      canonicalByNormalizedName.set(normalized, name);
    }
  }

  const importedTests = await all(
    `SELECT id, name
     FROM tests
     WHERE LOWER(TRIM(COALESCE(category, ''))) = 'imported legacy catalogue'
     ORDER BY id ASC`
  );

  for (const test of importedTests) {
    const normalized = normalizeCatalogueDisplayName(test.name);
    const canonicalName = CATALOGUE_DISPLAY_NAME_OVERRIDES.get(normalized)
      || canonicalByNormalizedName.get(normalized)
      || test.name;
    const replacement = abbreviationFirstCatalogueName(canonicalName);

    if (replacement === test.name) continue;

    // Never create a second catalogue row with the same visible name.  A
    // duplicate needs a deliberate merge, which this display-only repair does
    // not attempt.
    const conflictingTest = await get(
      "SELECT id FROM tests WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id <> ? LIMIT 1",
      [replacement, test.id]
    );
    if (conflictingTest) continue;

    await run("UPDATE tests SET name = ? WHERE id = ?", [replacement, test.id]);
  }
}

async function normalizeAbbreviationFirstCatalogueNames() {
  const exactNamesByCode = new Map([
    ["CBC", "CBC (Complete Blood Count)"],
    ["CBCESR", "CBC with ESR (Complete Blood Count with ESR)"],
    ["CBCABS", "CBC with Absolute Count (Complete Blood Count with Absolute Count)"],
    ["TSH001", "TSH (Thyroid Stimulating Hormone)"],
    ["SODIUM", "NA (Sodium, Serum)"],
    ["POTASSIUM", "K (Potassium, Serum)"],
    ["UREA", "Ur (Urea, Serum)"],
    ["CREATININE", "Cr (Creatinine, Serum)"],
  ]);
  const exactNamesByLegacyName = new Map([
    [normalizeCatalogueDisplayName("Complete Blood Count"), "CBC (Complete Blood Count)"],
    [normalizeCatalogueDisplayName("Complete Blood Count (CBC) with ESR"), "CBC with ESR (Complete Blood Count with ESR)"],
    [normalizeCatalogueDisplayName("Complete Blood Count (CBC) with Absolute Count"), "CBC with Absolute Count (Complete Blood Count with Absolute Count)"],
    [normalizeCatalogueDisplayName("Thyroid Stimulating Hormone (TSH)"), "TSH (Thyroid Stimulating Hormone)"],
    [normalizeCatalogueDisplayName("Sodium (Serum)"), "NA (Sodium, Serum)"],
    [normalizeCatalogueDisplayName("Potassium (Serum)"), "K (Potassium, Serum)"],
    [normalizeCatalogueDisplayName("Urea"), "Ur (Urea, Serum)"],
    [normalizeCatalogueDisplayName("Creatinine (Serum)"), "Cr (Creatinine, Serum)"],
  ]);
  const tests = await all("SELECT id, name, code FROM tests ORDER BY id ASC");
  for (const test of tests) {
    const replacement = exactNamesByCode.get(String(test.code || "").trim().toUpperCase())
      || exactNamesByLegacyName.get(normalizeCatalogueDisplayName(test.name))
      || abbreviationFirstCatalogueName(test.name);
    if (!replacement || replacement === test.name) continue;
    const conflictingTest = await get(
      "SELECT id FROM tests WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id <> ? LIMIT 1",
      [replacement, test.id]
    );
    if (!conflictingTest) await run("UPDATE tests SET name = ? WHERE id = ?", [replacement, test.id]);
  }
}

async function grantLegacyDueCollectionPermission() {
  // Before due collection was a separate permission, only receptionists and
  // administrators with billing access could collect an outstanding balance.
  // Preserve that established access exactly once; later checkbox changes made
  // by an administrator remain authoritative.
  const users = await all("SELECT id, role, permissions FROM users");
  const legacyCollectorRoles = new Set([ROLES.SUPERADMIN, ROLES.ADMIN, ROLES.RECEPTIONIST]);

  for (const user of users) {
    if (!legacyCollectorRoles.has(user.role) || !user.permissions) continue;

    try {
      const permissions = JSON.parse(user.permissions);
      if (!Array.isArray(permissions)
        || !permissions.includes(PERMISSIONS.MANAGE_BILLING)
        || permissions.includes(PERMISSIONS.COLLECT_DUE_PAYMENTS)) {
        continue;
      }

      await run("UPDATE users SET permissions = ? WHERE id = ?", [
        JSON.stringify([...new Set([...permissions, PERMISSIONS.COLLECT_DUE_PAYMENTS])]),
        user.id,
      ]);
    } catch (_error) {
      // Invalid legacy permission JSON is repaired by ensureUserDefaults().
    }
  }
}

async function repairImportedLegacyReportSchemas() {
  const testsWithoutParameters = await all(`
    SELECT t.id, t.name, t.sample_type
    FROM tests t
    WHERE LOWER(TRIM(COALESCE(t.category, ''))) = 'imported legacy catalogue'
      AND NOT EXISTS (
        SELECT 1 FROM test_parameters parameter
        WHERE parameter.test_id = t.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM test_bundle_items item
        WHERE item.bundle_test_id = t.id
      )
    ORDER BY t.id ASC
  `);
  const canonicalSchemaCache = new Map();

  for (const test of testsWithoutParameters) {
    const canonicalName = getCanonicalSchemaTargetForLegacyTest(test.name);
    let parameters = [];

    if (canonicalName) {
      if (!canonicalSchemaCache.has(canonicalName)) {
        const canonicalTest = await get(
          `SELECT id
           FROM tests
           WHERE LOWER(name) = LOWER(?)
             AND LOWER(TRIM(COALESCE(category, ''))) <> 'imported legacy catalogue'
           ORDER BY id ASC
           LIMIT 1`,
          [canonicalName]
        );
        const canonicalParameters = canonicalTest
          ? await all(
            `SELECT parameter_name, unit, normal_range, entry_mode, calculation_formula, calculation_precision
             FROM test_parameters
             WHERE test_id = ?
             ORDER BY display_order ASC, id ASC`,
            [canonicalTest.id]
          )
          : [];
        canonicalSchemaCache.set(canonicalName, canonicalParameters);
      }
      parameters = canonicalSchemaCache.get(canonicalName);
    }

    if (!parameters.length) {
      parameters = getFallbackReportParameters(test).map((parameter) => ({
        parameter_name: parameter.parameterName,
        unit: parameter.unit,
        normal_range: parameter.normalRange,
        entry_mode: parameter.entryMode,
        calculation_formula: parameter.calculationFormula,
        calculation_precision: parameter.calculationPrecision,
      }));
    }

    for (const [index, parameter] of parameters.entries()) {
      await run(
        `INSERT INTO test_parameters (
           test_id, parameter_name, unit, normal_range,
           entry_mode, calculation_formula, calculation_precision, display_order
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          test.id,
          parameter.parameter_name,
          parameter.unit || "",
          parameter.normal_range || "",
          parameter.entry_mode === "calculated" ? "calculated" : "manual",
          parameter.entry_mode === "calculated" ? (parameter.calculation_formula || null) : null,
          Number.isInteger(parameter.calculation_precision) ? parameter.calculation_precision : 2,
          index + 1,
        ]
      );
    }
  }
}

/**
 * The report-format import intentionally retained its original names.  Some
 * of those names are only spelling/formatting variants of a maintained test
 * which was subsequently added with a proper code, specimen and report
 * schema.  Keeping both active makes the catalogue needlessly confusing.
 *
 * This list is deliberately narrow.  It contains only aliases reviewed as
 * the same examination; specimen-specific and site-specific examinations
 * (for example, urine versus serum tests, or FNAC by anatomical site) are
 * not consolidated.  We deactivate rather than delete the older entry, and
 * only when it has never appeared on a visit or test bundle, so historical
 * reports are always preserved.
 */
async function retireDuplicateCatalogueTests() {
  const duplicates = [
    { duplicateName: "Des-gamma-carboxy Prothrombin (DCP)", duplicateCode: "PF033", canonicalName: "Des-Gamma Carboxy Prothrombin (DCP)" },
    { duplicateName: "25-OHVitaminD(TOTAL)", canonicalName: "Vitamin D, 25 - Hydroxy", legacyOnly: true },
    { duplicateName: "AFBCulture&Sensitivity", canonicalName: "AFB Culture & Sensitivity", legacyOnly: true },
    { duplicateName: "AntenatalProfile", canonicalName: "Antenatal Profile", legacyOnly: true },
    { duplicateName: "ANF (AntiNuclearFactor) Qualitative", canonicalName: "ANF (Anti Nuclear Factor) Qualitative", legacyOnly: true },
    { duplicateName: "ANF(AntiNuclearFactor)Quantitative", canonicalName: "ANF (Anti Nuclear Factor) Quantitative", legacyOnly: true, activateCanonical: true },
    { duplicateName: "CMV(Cytomegalovirus)IgM&IgG", canonicalName: "CMV (Cytomegalovirus) IgM & IgG", legacyOnly: true },
    { duplicateName: "ANF(AntiNudearFactor)Qualitative", canonicalName: "ANF (AntiNuclearFactor) Qualitative", legacyOnly: true },
    { duplicateName: "ANF(AntiNudearFactor)Quantitative", canonicalName: "ANF(AntiNuclearFactor)Quantitative", legacyOnly: true },
    { duplicateName: "CT(Clotting Time)", canonicalName: "Clotting Time", legacyOnly: true },
    { duplicateName: "Creatinine", canonicalName: "Creatinine (Serum)", legacyOnly: true },
    { duplicateName: "ElectrolyteProfile", canonicalName: "Electrolytes", legacyOnly: true },
    { duplicateName: "FT3&TSH", canonicalName: "FT3 & TSH", legacyOnly: true },
    { duplicateName: "FT3,FT4&TSH", canonicalName: "FT3, FT4 & TSH", legacyOnly: true },
    { duplicateName: "Folic Acid", canonicalName: "Vitamin B9 (Folic Acid / Folate)", legacyOnly: true },
    { duplicateName: "GlucosePp(PostPrandial)", canonicalName: "Post Prandial Blood Sugar (PPBS)", legacyOnly: true },
    { duplicateName: "Hepatitis B surface Antibody (HBsAb)", canonicalName: "Hepatitis B Surface Antibody (Anti-HBs)", legacyOnly: true },
    { duplicateName: "LFT (Liver Function Test)", canonicalName: "Liver Function Test (LFT)", legacyOnly: true },
    { duplicateName: "Mantoux Test", canonicalName: "Mantoux Test (Tuberculin Skin Test)", legacyOnly: true },
    { duplicateName: "RA (Rheumatoid Factor) Test. 1", canonicalName: "Rheumatoid Factor, RA", legacyOnly: true },
    { duplicateName: "SerumVitaminB12Estimation", canonicalName: "Vitamin B12", legacyOnly: true },
    { duplicateName: "Skin Biopsy", canonicalName: "Histopathology Skin Biopsy", legacyOnly: true },
    { duplicateName: "SputumAFBStain", canonicalName: "Sputum Examination, AFB", legacyOnly: true },
    { duplicateName: "Stool Culture & Sensitivity", canonicalName: "Stool Culture", legacyOnly: true },
    { duplicateName: "TIBC (Total Iron Binding Capacity)", canonicalName: "Total Iron Binding Capacity (TIBC)", legacyOnly: true },
    { duplicateName: "Testosterone", canonicalName: "Testosterone, Total", legacyOnly: true },
    { duplicateName: "Typhi DotIgG&IgM", canonicalName: "Typhidot", legacyOnly: true },
    { duplicateName: "UrineRedusing Substence", canonicalName: "Urine Reducing Substance", legacyOnly: true },
    { duplicateName: "JSGGuidedBiopsy", canonicalName: "USG Guided Biopsy", legacyOnly: true },
    { duplicateName: "VitaminDTotal-25OH", canonicalName: "Vitamin D, 25 - Hydroxy", legacyOnly: true },
  ];

  for (const duplicate of duplicates) {
    const duplicateCriteria = ["LOWER(name) = LOWER(?)"];
    const duplicateValues = [duplicate.duplicateName];
    if (duplicate.duplicateCode) {
      duplicateCriteria.push("UPPER(COALESCE(code, '')) = UPPER(?)");
      duplicateValues.push(duplicate.duplicateCode);
    }
    if (duplicate.legacyOnly) {
      duplicateCriteria.push("LOWER(TRIM(COALESCE(category, ''))) = 'imported legacy catalogue'");
    }

    const duplicateTest = await get(
      `SELECT id FROM tests WHERE ${duplicateCriteria.join(" AND ")} ORDER BY id ASC LIMIT 1`,
      duplicateValues
    );
    const canonicalTest = await get(
      "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
      [duplicate.canonicalName]
    );

    if (!duplicateTest || !canonicalTest || duplicateTest.id === canonicalTest.id) continue;

    const usage = await get(
      `SELECT
         EXISTS(SELECT 1 FROM visit_tests WHERE test_id = ?) AS has_visit_use,
         EXISTS(SELECT 1 FROM test_bundle_items WHERE bundle_test_id = ? OR component_test_id = ?) AS has_bundle_use`,
      [duplicateTest.id, duplicateTest.id, duplicateTest.id]
    );

    if (usage.has_visit_use || usage.has_bundle_use) continue;
    if (duplicate.activateCanonical) await run("UPDATE tests SET active = 1 WHERE id = ?", [canonicalTest.id]);
    await run("UPDATE tests SET active = 0 WHERE id = ?", [duplicateTest.id]);
  }
}

async function upgradeCbcCalculationDefaults() {
  const cbcTests = await all(
    "SELECT id FROM tests WHERE LOWER(name) LIKE '%complete blood count%' OR LOWER(code) = 'cbc'"
  );
  const expectedCalculations = new Map([
    ["MCV (Mean Corpuscular Volume)", { formula: "{PCV (Packed Cell Volume)} * 10 / {Erythrocytes}", precision: 2 }],
    ["MCH (Mean Corpuscular Haemoglobin)", { formula: "{Hb(Haemoglobin)} * 10 / {Erythrocytes}", precision: 1 }],
    ["MCHC (Mean Corpuscular Hb. Concentration)", { formula: "{Hb(Haemoglobin)} * 100 / {PCV (Packed Cell Volume)}", precision: 1 }],
    ["Absolute Neutrophils", { formula: "{Leukocytes} * {Neutrophils} / 100", precision: 0 }],
    ["Absolute Lymphocytes", { formula: "{Leukocytes} * {Lymphocytes} / 100", precision: 0 }],
    ["Absolute Eosinophils", { formula: "{Leukocytes} * {Eosinophils} / 100", precision: 0 }],
    ["Absolute Monocytes", { formula: "{Leukocytes} * {Monocytes} / 100", precision: 0 }],
    ["Absolute Basophils", { formula: "{Leukocytes} * {Basophils} / 100", precision: 0 }],
  ]);
  const legacyPcvFormula = "{erythrocytes} * {mcv (mean corpuscular volume)} / 10";

  for (const test of cbcTests) {
    for (const [parameterName, calculation] of expectedCalculations) {
      await run(
        `UPDATE test_parameters
         SET entry_mode = 'calculated', calculation_formula = ?, calculation_precision = ?
         WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
           AND (calculation_formula IS NULL OR calculation_formula = '')`,
        [calculation.formula, calculation.precision, test.id, parameterName]
      );
    }

    const pcv = await get(
      `SELECT id, calculation_formula FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)`,
      [test.id, "PCV (Packed Cell Volume)"]
    );
    if (pcv && String(pcv.calculation_formula || "").trim().toLowerCase() === legacyPcvFormula) {
      await run(
        `UPDATE test_parameters
         SET entry_mode = 'manual', calculation_formula = NULL, calculation_precision = 2
         WHERE id = ?`,
        [pcv.id]
      );
    }
  }
}

function normalizeCbcParameterName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function getCbcDefinitionsForTest(testName) {
  const normalizedName = String(testName || "").toLowerCase();
  const matchingVariant = CBC_REPORT_TESTS.find((test) => test.name.toLowerCase() === normalizedName);
  return matchingVariant ? matchingVariant.parameters : CBC_COMMON_PARAMETERS;
}

async function normalizeCbcCatalogParameters() {
  const cbcTests = await all(
    "SELECT id, name FROM tests WHERE LOWER(name) LIKE '%complete blood count%' OR LOWER(code) = 'cbc'"
  );

  for (const test of cbcTests) {
    const definitions = getCbcDefinitionsForTest(test.name);
    const catalogParameters = await all(
      "SELECT id, parameter_name FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC",
      [test.id]
    );

    for (const [index, definition] of definitions.entries()) {
      const acceptedNames = new Set(
        [definition.parameterName, definition.label, ...(definition.aliases || [])]
          .map(normalizeCbcParameterName)
      );
      const matches = catalogParameters.filter((parameter) =>
        acceptedNames.has(normalizeCbcParameterName(parameter.parameter_name))
      );
      const canonical = matches.find((parameter) =>
        normalizeCbcParameterName(parameter.parameter_name) === normalizeCbcParameterName(definition.parameterName)
      ) || matches[0];
      const entryMode = definition.entryMode === "calculated" ? "calculated" : "manual";
      const formula = entryMode === "calculated" ? (definition.formula || null) : null;
      const precision = Number.isInteger(definition.precision) ? definition.precision : 2;

      if (canonical) {
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?,
               calculation_formula = ?, calculation_precision = ?, display_order = ?
           WHERE id = ?`,
          [
            definition.parameterName,
            definition.unit || "",
            definition.normalRange || "",
            entryMode,
            formula,
            precision,
            index + 1,
            canonical.id,
          ]
        );

        for (const duplicate of matches) {
          if (duplicate.id !== canonical.id) {
            await run("DELETE FROM test_parameters WHERE id = ?", [duplicate.id]);
          }
        }
      } else {
        await run(
          `INSERT INTO test_parameters (
             test_id, parameter_name, unit, normal_range,
             entry_mode, calculation_formula, calculation_precision, display_order
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            test.id,
            definition.parameterName,
            definition.unit || "",
            definition.normalRange || "",
            entryMode,
            formula,
            precision,
            index + 1,
          ]
        );
      }
    }
  }
}

async function seedCbcReportTests() {
  let standardCbc = await get(
    "SELECT id FROM tests WHERE LOWER(name) IN (LOWER(?), LOWER(?)) OR LOWER(code) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["CBC (Complete Blood Count)", "Complete Blood Count", "CBC"]
  );
  if (!standardCbc) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["CBC (Complete Blood Count)", "CBC", "Hematology", "Whole Blood", 8, buildNow()]
    );
    standardCbc = { id: created.id };
  }
  await ensureCbcParameters(standardCbc.id, CBC_COMMON_PARAMETERS);

  for (const test of CBC_REPORT_TESTS) {
    const legacyName = test.variant === "esr"
      ? "Complete Blood Count (CBC) with ESR"
      : "Complete Blood Count (CBC) with Absolute Count";
    let existing = await get(
      "SELECT id FROM tests WHERE LOWER(name) IN (LOWER(?), LOWER(?)) OR LOWER(code) = LOWER(?) ORDER BY id ASC LIMIT 1",
      [test.name, legacyName, test.code]
    );
    if (!existing) {
      const created = await run(
        `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
         VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
        [test.name, test.code, test.category, test.sampleType, test.turnaroundHours, buildNow()]
      );
      existing = { id: created.id };
    }

    await ensureCbcParameters(existing.id, test.parameters);
  }
}

async function addStandardCbcEsrEntry() {
  const tests = await all("SELECT id, name, report_body FROM tests WHERE LOWER(name) LIKE '%complete blood count%' OR LOWER(code) = 'cbc'");
  const aliases = new Set([CBC_STANDARD_ESR_PARAMETER.parameterName, CBC_STANDARD_ESR_PARAMETER.label, ...CBC_STANDARD_ESR_PARAMETER.aliases].map(normalizeCbcParameterName));
  await transaction(async () => {
    for (const test of tests) {
      if (getCbcVariant(test.name) !== 'standard' || String(test.report_body || '').trim()) continue;
      const parameters = await all('SELECT parameter_name FROM test_parameters WHERE test_id = ?', [test.id]);
      if (parameters.some(row => aliases.has(normalizeCbcParameterName(row.parameter_name)))) continue;
      const oldNames = await all('SELECT DISTINCT r.parameter_name FROM results r JOIN visit_tests vt ON vt.id = r.visit_test_id WHERE vt.test_id = ?', [test.id]);
      const priorEsrNames = [...new Set(oldNames.map(row => String(row.parameter_name || '').trim()).filter(name => aliases.has(normalizeCbcParameterName(name))))];
      // Multiple historical aliases need a lab review rather than a schema
      // change that could hide a previously entered result on the next save.
      if (priorEsrNames.length > 1) continue;
      const last = await get('SELECT COALESCE(MAX(display_order), 0) AS position FROM test_parameters WHERE test_id = ?', [test.id]);
      await run("INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, entry_mode, display_order) VALUES (?, ?, ?, '', 'manual', ?)",
        [test.id, priorEsrNames[0] || CBC_STANDARD_ESR_PARAMETER.parameterName, CBC_STANDARD_ESR_PARAMETER.unit, Number(last.position) + 1]);
    }
  });
}

async function configureDefaultCalculatedParameters() {
  const definitions = [
    {
      testNamePattern: "%liver function test%",
      parameters: [
        { names: ["Bilirubin Indirect"], formula: "{Bilirubin Total} - {Bilirubin Direct}", precision: 2 },
        { names: ["Globulin"], formula: "{Total Protein} - {Albumin}", precision: 2 },
        { names: ["A : G Ratio", "A G Ratio", "A:G Ratio"], formula: "{Albumin} / {Globulin}", precision: 2 },
      ],
    },
    {
      testNamePattern: "%prothrombin time%",
      parameters: [
        { names: ["Prothrombin Ratio (PR)"], formula: "{Patient value} / {Mean Normal Prothrombin Time (PT)}", precision: 2 },
        { names: ["International Normalized Ratio (INR)"], formula: "{Patient value} / {Mean Normal Prothrombin Time (PT)}", precision: 2 },
      ],
    },
  ];

  for (const definition of definitions) {
    const tests = await all(
      "SELECT id FROM tests WHERE LOWER(name) LIKE LOWER(?)",
      [definition.testNamePattern]
    );

    for (const test of tests) {
      for (const parameterDefinition of definition.parameters) {
        for (const parameterName of parameterDefinition.names) {
          const parameter = await get(
            `SELECT id, calculation_formula
             FROM test_parameters
             WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
             ORDER BY display_order ASC, id ASC LIMIT 1`,
            [test.id, parameterName]
          );

          if (!parameter || parameter.calculation_formula) continue;

          await run(
            `UPDATE test_parameters
             SET entry_mode = 'calculated', calculation_formula = ?, calculation_precision = ?
             WHERE id = ?`,
            [parameterDefinition.formula, parameterDefinition.precision, parameter.id]
          );
          break;
        }
      }
    }
  }
}

async function ensureAbsoluteNeutrophilCountTestConfiguration() {
  let ancTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["ANC (Absolute Neutrophil Count)"]
  ) || await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Absolute Neutrophils Count"]
  ) || await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Absolute Neutrophil Count"]
  );

  if (!ancTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["ANC (Absolute Neutrophil Count)", "ANC4706", "Hematology", "Blood", 1, buildNow()]
    );
    ancTest = { id: created.id };
  }

  await run(
    `UPDATE tests
     SET name = ?, code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1
     WHERE id = ?`,
    ["ANC (Absolute Neutrophil Count)", "ANC4706", "Hematology", "Blood", 1, ancTest.id]
  );

  const ancParameter = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [ancTest.id, "ABSOLUTE NEUTROPHIL COUNT"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [ancTest.id]
  );

  if (ancParameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["ABSOLUTE NEUTROPHIL COUNT", "thou/mm3", "2.00 - 7.00", ancParameter.id]
    );
  } else {
    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [ancTest.id, "ABSOLUTE NEUTROPHIL COUNT", "thou/mm3", "2.00 - 7.00"]
    );
  }

  let apcTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["APC (Absolute Polymorphs Count)"]
  );

  if (!apcTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["APC (Absolute Polymorphs Count)", "APC4706", "Hematology", "Blood", 24, buildNow()]
    );
    apcTest = { id: created.id };
  }

  const apcParameter = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [apcTest.id, "ABSOLUTE POLYMORPHS COUNT (APC)"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [apcTest.id]
  );

  if (apcParameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["ABSOLUTE POLYMORPHS COUNT (APC)", "cells/mcL", "1500 - 7500", apcParameter.id]
    );
  } else {
    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [apcTest.id, "ABSOLUTE POLYMORPHS COUNT (APC)", "cells/mcL", "1500 - 7500"]
    );
  }
}

async function ensureAbsoluteCountTestConfigurations() {
  const definitions = [
    {
      name: "Absolute Lymphocyte Count (ALC)",
      aliases: ["Absolute Lymphocyte Count", "Absolute Lymphocytes Count"],
      code: "ABS6622",
      parameterName: "ABSOLUTE LYMPHOCYTE COUNT (ALC)",
      parameterSearch: "%lymphocyte%",
      normalRange: "1300 - 3500",
    },
    {
      name: "Absolute Eosinophil Count (AEC)",
      aliases: ["Absolute Eosinophil Count", "Absolute Eosinophils Count"],
      code: "ABS5177",
      parameterName: "ABSOLUTE EOSINOPHIL COUNT (AEC)",
      parameterSearch: "%eosinophil%",
      normalRange: "0 - 500",
    },
    {
      name: "Absolute Monocyte Count (AMC)",
      aliases: ["Absolute Monocyte Count", "Absolute Monocytes Count"],
      code: "AMC1005",
      parameterName: "ABSOLUTE MONOCYTE COUNT (AMC)",
      parameterSearch: "%monocyte%",
      normalRange: "200 - 950",
    },
    {
      name: "Absolute Basophil Count (ABC)",
      aliases: ["Absolute Basophil Count", "Absolute Basophils Count"],
      code: "ABC1004",
      parameterName: "ABSOLUTE BASOPHIL COUNT (ABC)",
      parameterSearch: "%basophil%",
      normalRange: "0 - 300",
    },
  ];

  for (const definition of definitions) {
    const matchingNames = [definition.name, ...definition.aliases];
    const placeholders = matchingNames.map(() => "LOWER(?)").join(", ");
    let test = await get(
      `SELECT id FROM tests
       WHERE LOWER(name) IN (${placeholders})
       ORDER BY id ASC LIMIT 1`,
      matchingNames
    );

    if (!test) {
      const created = await run(
        `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
         VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
        [definition.name, definition.code, "Hematology", "Blood", 24, buildNow()]
      );
      test = { id: created.id };
    }

    await run(
      `UPDATE tests
       SET name = ?, code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1
       WHERE id = ?`,
      [definition.name, definition.code, "Hematology", "Blood", 24, test.id]
    );

    const parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) LIKE ?
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [test.id, definition.parameterSearch]
    ) || await get(
      "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
      [test.id]
    );

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
         WHERE id = ?`,
        [definition.parameterName, "cells/mcL", definition.normalRange, parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [test.id, definition.parameterName, "cells/mcL", definition.normalRange]
    );
  }
}

async function ensureEsrTestConfiguration() {
  const aliases = [
    "ESR (Erythrocyte Sedimentation Rate)",
    "Erythrocyte Sedimentation Rate",
    "ESR",
  ];
  const placeholders = aliases.map(() => "LOWER(?)").join(", ");
  let test = await get(
    `SELECT id FROM tests
     WHERE LOWER(name) IN (${placeholders})
     ORDER BY id ASC LIMIT 1`,
    aliases
  );

  if (!test) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["ESR (Erythrocyte Sedimentation Rate)", "ESR7260", "Hematology", "Blood", 24, buildNow()]
    );
    test = { id: created.id };
  }

  await run(
    `UPDATE tests
     SET name = ?, code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1
     WHERE id = ?`,
    ["ESR (Erythrocyte Sedimentation Rate)", "ESR7260", "Hematology", "Blood", 24, test.id]
  );

  const parameter = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [test.id, "ESR"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [test.id]
  );

  if (parameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["ESR", "mm/hr", "0 - 15", parameter.id]
    );
    return;
  }

  await run(
    `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
     VALUES (?, ?, ?, ?, 1)`,
    [test.id, "ESR", "mm/hr", "0 - 15"]
  );
}

async function ensureIndividualHematologyReportTestConfigurations() {
  const definitions = [
    {
      name: "Prothrombin Time Studies",
      aliases: ["Prothrombin Time with INR", "Prothrombin Time (PT)", "Prothrombin Time", "PT"],
      code: "PTM1097",
      sampleType: "Citrated plasma",
      parameters: [
        { name: "Mean Normal Prothrombin Time (PT)", aliases: ["Mean Normal PT"], unit: "Sec", normalRange: "" },
        { name: "Patient value", aliases: ["Patient Value", "Prothrombin Time"], unit: "Sec", normalRange: "9.60 - 11.70" },
        { name: "Prothrombin Ratio (PR)", aliases: ["Prothrombin Ratio", "PR"], unit: "", normalRange: "" },
        { name: "International Normalized Ratio (INR)", aliases: ["International Normalised Ratio (INR)", "INR"], unit: "", normalRange: "0.90 - 1.10" },
      ],
    },
    {
      name: "Direct Coombs Test",
      aliases: ["Coombs Test, Direct, Serum", "Direct Antiglobulin Test", "DAT"],
      code: "DCT1006",
      sampleType: "EDTA Whole Blood",
      parameters: [
        { name: "COOMBS TEST, DIRECT, SERUM", aliases: ["Direct Coombs Test", "Result"], unit: "", normalRange: "" },
      ],
    },
    {
      name: "Indirect Coombs Test",
      aliases: ["Coombs Test, Indirect, Serum", "Indirect Antiglobulin Test", "ICT"],
      code: "ICT1008",
      sampleType: "Serum",
      parameters: [
        { name: "Result", aliases: ["COOMBS TEST, INDIRECT, SERUM", "Indirect Coombs Test"], unit: "", normalRange: "" },
        { name: "Titre", aliases: ["Titer"], unit: "", normalRange: "" },
      ],
    },
    {
      name: "Fibrinogen",
      aliases: ["Fibrinogen, Clotting Activity"],
      code: "FIB1007",
      sampleType: "Citrated plasma",
      parameters: [
        { name: "FIBRINOGEN, CLOTTING ACTIVITY", aliases: ["Fibrinogen"], unit: "mg/dL", normalRange: "200.00 - 400.00" },
      ],
    },
    {
      name: "Reticulocyte Count",
      aliases: ["RETICULOCYTE COUNT", "Reticulocyte Count (%)"],
      code: "RETIC",
      sampleType: "Whole Blood",
      parameters: [
        { name: "RETICULOCYTE COUNT", aliases: ["Reticulocyte Count"], unit: "%", normalRange: "0.5 - 2.5" },
      ],
    },
    {
      name: "Activated partial thromboplastin time, APTT",
      aliases: ["APTT", "APTT (Activated Partial Thromboplastin Time)", "Activated Partial Thromboplastin Time (APTT)"],
      code: "APTT1098",
      sampleType: "Citrated plasma",
      parameters: [
        { name: "Patient Value", aliases: ["APTT Patient Value"], unit: "Sec", normalRange: "23.70 - 33.00" },
        { name: "Control Value", aliases: ["APTT Control Value"], unit: "Sec", normalRange: "" },
      ],
    },
    {
      name: "Thrombin Time (TT)",
      aliases: ["Thrombin Time", "TT", "Thrombin Clotting Time"],
      code: "TT1099",
      sampleType: "Citrated Plasma",
      parameters: [
        { name: "Thrombin Time (TT)", aliases: ["Patient Value", "TT", "Thrombin Clotting Time"], unit: "seconds", normalRange: "Laboratory-validated, method-specific reference interval" },
        { name: "Control Time", aliases: ["Control Value", "Normal Control"], unit: "seconds", normalRange: "" },
        { name: "Comments", aliases: ["Comment", "Interpretation"], unit: "", normalRange: "" },
      ],
    },
    {
      name: "Differential Leucocyte Count (DLC)",
      aliases: ["DLC", "Differential Leucocyte Count", "Differential Leukocyte Count"],
      code: "DLC1003",
      sampleType: "Blood",
      parameters: [
        { name: "Neutrophils", aliases: ["Neutrophil"], unit: "%", normalRange: "50 - 62" },
        { name: "Lymphocytes", aliases: ["Lymphocyte"], unit: "%", normalRange: "20 - 40" },
        { name: "Eosinophils", aliases: ["Eosinophil"], unit: "%", normalRange: "00 - 06" },
        { name: "Monocytes", aliases: ["Monocyte"], unit: "%", normalRange: "00 - 10" },
        { name: "Basophils", aliases: ["Basophil"], unit: "%", normalRange: "00 - 02" },
      ],
    },
    {
      name: "Total Leucocyte Count (TLC / TC / WBC)",
      aliases: ["Total Leucocyte Count (TLC)", "Total Leukocyte Count (TLC)", "TLC", "TC", "WBC", "WBC Count", "Total WBC Count", "White Blood Cell Count"],
      code: "TLC",
      sampleType: "Blood",
      parameters: [
        { name: "TOTAL LEUCOCYTE COUNT (TLC)", aliases: ["TLC", "TC", "WBC", "WBC Count", "Total WBC Count", "Total Leukocyte Count"], unit: "cumm", normalRange: "4000-11000" },
      ],
    },
    {
      name: "Red Blood Cell (RBC) Count",
      aliases: ["RBC", "RBC Count", "Red Blood Cell Count"],
      code: "RBC",
      sampleType: "Blood",
      parameters: [
        { name: "Total RBC Count", aliases: ["RBC Count", "Erythrocytes"], unit: "mill/cumm", normalRange: "4.5 - 5.5" },
      ],
    },
    {
      name: "Hematocrit (HCT / PCV)",
      aliases: ["Hematocrit (HCT)", "Haematocrit (HCT)", "HCT", "PCV", "Packed Cell Volume (PCV)", "Hematocrit", "Haematocrit"],
      code: "HCT",
      sampleType: "Blood",
      parameters: [
        {
          name: "HCT / PCV",
          aliases: ["HCT", "PCV", "Hematocrit (HCT)", "Haematocrit (HCT)", "Packed Cell Volume (PCV)", "Hematocrit", "Haematocrit"],
          unit: "%",
          normalRange: "40 - 50",
        },
      ],
    },
    {
      name: "Mean Platelet Volume (MPV)",
      aliases: ["MPV", "Mean Platelet Volume"],
      code: "MPV",
      sampleType: "Whole Blood",
      parameters: [
        { name: "Mean Platelet Volume (MPV)", aliases: ["MPV", "Result"], unit: "fL", normalRange: "6.50 - 12.00", entryMode: "manual" },
      ],
    },
    {
      name: "Mean Corpuscular Volume (MCV)",
      aliases: ["MCV", "Mean Corpuscular Volume"],
      code: "MCV",
      sampleType: "Blood",
      parameters: [
        { name: "Hematocrit (HCT / PCV)", aliases: ["HCT", "PCV", "Hematocrit", "Haematocrit", "Packed Cell Volume"], unit: "%", normalRange: "", entryMode: "manual" },
        { name: "Red Blood Cell (RBC) Count", aliases: ["RBC", "RBC Count", "Total RBC Count", "Erythrocytes"], unit: "mill/cumm", normalRange: "", entryMode: "manual" },
        { name: "Mean Corpuscular Volume (MCV)", aliases: ["MCV"], unit: "fL", normalRange: "83.00 - 101.00", entryMode: "calculated", formula: "{Hematocrit (HCT / PCV)} * 10 / {Red Blood Cell (RBC) Count}", precision: 2 },
      ],
    },
    {
      name: "Mean Corpuscular Hemoglobin (MCH)",
      aliases: ["MCH", "Mean Corpuscular Haemoglobin", "Mean Corpuscular Hemoglobin"],
      code: "MCH",
      sampleType: "Blood",
      parameters: [
        { name: "Hemoglobin (Hb)", aliases: ["Hb", "Hb(Haemoglobin)", "Hemoglobin", "Haemoglobin"], unit: "g/dL", normalRange: "", entryMode: "manual" },
        { name: "Red Blood Cell (RBC) Count", aliases: ["RBC", "RBC Count", "Total RBC Count", "Erythrocytes"], unit: "mill/cumm", normalRange: "", entryMode: "manual" },
        { name: "Mean Corpuscular Hemoglobin (MCH)", aliases: ["MCH", "Mean Corpuscular Haemoglobin"], unit: "pg", normalRange: "27.0 - 32.0", entryMode: "calculated", formula: "{Hemoglobin (Hb)} * 10 / {Red Blood Cell (RBC) Count}", precision: 1 },
      ],
    },
    {
      name: "Mean Corpuscular Hemoglobin Concentration (MCHC)",
      aliases: ["MCHC", "Mean Corpuscular Hb. Concentration"],
      code: "MCHC",
      sampleType: "Blood",
      parameters: [
        { name: "Hemoglobin (Hb)", aliases: ["Hb", "Hb(Haemoglobin)", "Hemoglobin", "Haemoglobin"], unit: "g/dL", normalRange: "", entryMode: "manual" },
        { name: "Hematocrit (HCT / PCV)", aliases: ["HCT", "PCV", "Hematocrit", "Haematocrit", "Packed Cell Volume"], unit: "%", normalRange: "", entryMode: "manual" },
        { name: "MCHC", aliases: ["Mean Corpuscular Hemoglobin Concentration", "Mean Corpuscular Hb. Concentration"], unit: "g/dL", normalRange: "32.5 - 34.5", entryMode: "calculated", formula: "{Hemoglobin (Hb)} * 100 / {Hematocrit (HCT / PCV)}", precision: 1 },
      ],
    },
    {
      name: "Platelet Count",
      aliases: ["Platelets Count", "Platelet Cell Count"],
      code: "PLT1001",
      sampleType: "Blood",
      parameters: [
        { name: "Platelet Count", aliases: ["PLATELET COUNT", "Platelets"], unit: "cumm", normalRange: "150000 - 410000" },
      ],
    },
    {
      name: "TORCH Panel (IgG)",
      aliases: ["TORCH IgG Panel", "TORCH Profile (IgG)", "TORCH Panel IgG"],
      code: "TORCHIGG",
      category: "Serology",
      sampleType: "Serum",
      parameters: [
        { name: "Toxoplasma gondii IgG", aliases: ["Toxoplasma IgG", "Toxo IgG"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Rubella Virus IgG", aliases: ["Rubella IgG"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Cytomegalovirus (CMV) IgG", aliases: ["Cytomegalovirus IgG", "CMV IgG"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Herpes Simplex Virus 1 (HSV-1) IgG", aliases: ["HSV-1 IgG", "Herpes simplex virus 1 IgG"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Herpes Simplex Virus 2 (HSV-2) IgG", aliases: ["HSV-2 IgG", "Herpes simplex virus 2 IgG"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "" },
      ],
    },
    {
      name: "TORCH Panel (IgM)",
      aliases: ["TORCH IgM Panel", "TORCH Profile (IgM)", "TORCH Panel IgM"],
      code: "TORCHIGM",
      category: "Serology",
      sampleType: "Serum",
      parameters: [
        { name: "Toxoplasma gondii IgM", aliases: ["Toxoplasma IgM", "Toxo IgM"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Rubella Virus IgM", aliases: ["Rubella IgM"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Cytomegalovirus (CMV) IgM", aliases: ["Cytomegalovirus IgM", "CMV IgM"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Herpes Simplex Virus 1 (HSV-1) IgM", aliases: ["HSV-1 IgM", "Herpes simplex virus 1 IgM"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Herpes Simplex Virus 2 (HSV-2) IgM", aliases: ["HSV-2 IgM", "Herpes simplex virus 2 IgM"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "" },
      ],
    },
    {
      name: "TORCH Profile",
      aliases: ["TORCH Panel", "TORCH Profile, IgG & IgM", "TORCH PANEL, IgG & IgM, SERUM"],
      code: "TORCH",
      category: "Serology",
      sampleType: "Serum",
      parameters: [
        { name: "Toxoplasma IgG", aliases: ["Toxo IgG"], unit: "IU/mL", normalRange: "< 7.20" },
        { name: "Toxoplasma IgM", aliases: ["Toxo IgM"], unit: "AU/mL", normalRange: "< 10.00" },
        { name: "Rubella IgG", aliases: [], unit: "IU/mL", normalRange: "< 7.00" },
        { name: "Rubella IgM", aliases: [], unit: "AU/mL", normalRange: "< 20.00" },
        { name: "Cytomegalovirus IgG", aliases: ["CMV IgG"], unit: "U/mL", normalRange: "< 12.00" },
        { name: "Cytomegalovirus IgM", aliases: ["CMV IgM"], unit: "U/mL", normalRange: "< 18.00" },
        { name: "Herpes simplex virus 1+2 IgG", aliases: ["HSV 1+2 IgG", "HSV IgG"], unit: "Index", normalRange: "< 0.90" },
        { name: "Herpes simplex virus 1+2 IgM", aliases: ["HSV 1+2 IgM", "HSV IgM"], unit: "Index", normalRange: "< 0.90" },
      ],
    },
    {
      name: "Tumour Necrosis Factor (TNF), Alpha",
      aliases: ["Tumor Necrosis Factor (TNF), Alpha", "TNF Alpha", "TNF-α"],
      code: "TNFA",
      category: "Immunology",
      sampleType: "Plasma (1 ml)",
      parameters: [
        { name: "TUMOUR NECROSIS FACTOR (TNF), ALPHA", aliases: ["TNF Alpha", "TNF-α", "Tumor Necrosis Factor Alpha"], unit: "pg/mL", normalRange: "< = 2.80" },
      ],
    },
    {
      name: "CMV (Cytomegalovirus) IgM & IgG",
      aliases: ["Cytomegalovirus (CMV) IgM & IgG", "Cytomegalovirus (CMV) IgG & IgM", "Cytomegalovirus IgM & IgG", "CMV IgG & IgM"],
      code: "CMVIGMIGG",
      category: "Serology",
      sampleType: "Serum",
      parameters: [
        { name: "Cytomegalovirus (CMV) IgM", aliases: ["Cytomegalovirus IgM", "CMV IgM"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Cytomegalovirus (CMV) IgG", aliases: ["Cytomegalovirus IgG", "CMV IgG"], unit: "", normalRange: "Laboratory-validated assay interpretation" },
        { name: "Specimen", aliases: ["Sample Type"], unit: "", normalRange: "" },
        { name: "Method / Analyzer", aliases: ["Method", "Analyzer"], unit: "", normalRange: "" },
        { name: "Clinical Details / Indication", aliases: ["Clinical Details", "Indication"], unit: "", normalRange: "" },
        { name: "Comments", aliases: ["Comment", "Remarks"], unit: "", normalRange: "" },
      ],
    },
    {
      name: "Hb(Haemoglobin)",
      aliases: ["Hemoglobin (Hb)", "Haemoglobin (Hb)", "Hemoglobin", "Haemoglobin"],
      code: "HBX3289",
      sampleType: "Blood",
      parameters: [
        { name: "Hemoglobin (Hb)", aliases: ["Hemoglobin", "Haemoglobin", "Hb"], unit: "g/dL", normalRange: "13.5 - 17.5" },
      ],
    },
  ];

  for (const definition of definitions) {
    const matchingNames = [definition.name, ...definition.aliases];
    const namePlaceholders = matchingNames.map(() => "LOWER(?)").join(", ");
    let test = await get(
      `SELECT id, code FROM tests
       WHERE LOWER(name) IN (${namePlaceholders})
       ORDER BY id ASC LIMIT 1`,
      matchingNames
    );

    if (!test) {
      const created = await run(
        `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
         VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
        [definition.name, definition.code, definition.category || "Hematology", definition.sampleType, 24, buildNow()]
      );
      test = { id: created.id };
    }

    const codeOwner = await get(
      "SELECT id FROM tests WHERE LOWER(code) = LOWER(?) ORDER BY id ASC LIMIT 1",
      [definition.code]
    );
    // A historic import can contain the desired display name and desired code
    // on different records. Keep the named record's code in that case rather
    // than merging tests or failing startup.
    const codeToKeep = codeOwner && Number(codeOwner.id) !== Number(test.id)
      ? String(test.code || "").trim()
      : definition.code;

    await run(
      `UPDATE tests
       SET name = ?, code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1
       WHERE id = ?`,
      [definition.name, codeToKeep, definition.category || "Hematology", definition.sampleType, 24, test.id]
    );

    for (const [index, parameterDefinition] of definition.parameters.entries()) {
      const parameterNames = [parameterDefinition.name, ...(parameterDefinition.aliases || [])];
      const parameterPlaceholders = parameterNames.map(() => "LOWER(?)").join(", ");
      let parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) IN (${parameterPlaceholders})
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [test.id, ...parameterNames]
      );

      if (!parameter && index === 0) {
        parameter = await get(
          "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
          [test.id]
        );
      }

      if (parameter) {
        const entryMode = parameterDefinition.entryMode === "calculated" ? "calculated" : "manual";
        const formula = entryMode === "calculated" ? (parameterDefinition.formula || null) : null;
        const precision = Number.isInteger(parameterDefinition.precision) ? parameterDefinition.precision : 2;
        await run(
          `UPDATE test_parameters
           SET parameter_name = ?, unit = ?, normal_range = ?, entry_mode = ?, calculation_formula = ?, calculation_precision = ?, display_order = ?
           WHERE id = ?`,
          [parameterDefinition.name, parameterDefinition.unit, parameterDefinition.normalRange, entryMode, formula, precision, index + 1, parameter.id]
        );
        continue;
      }

      const entryMode = parameterDefinition.entryMode === "calculated" ? "calculated" : "manual";
      const formula = entryMode === "calculated" ? (parameterDefinition.formula || null) : null;
      const precision = Number.isInteger(parameterDefinition.precision) ? parameterDefinition.precision : 2;
      await run(
        `INSERT INTO test_parameters (
           test_id, parameter_name, unit, normal_range,
           entry_mode, calculation_formula, calculation_precision, display_order
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [test.id, parameterDefinition.name, parameterDefinition.unit, parameterDefinition.normalRange, entryMode, formula, precision, index + 1]
      );
    }
  }
}

async function ensureHbTlcDlcEsrProfileBundle() {
  const profileName = "Hb + TLC/TC/WBC + DLC + ESR Profile";
  let profile = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?) ORDER BY id ASC LIMIT 1",
    [profileName, "HBTLCDLCESR"]
  );

  if (!profile) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      [profileName, "HBTLCDLCESR", "Profile", "Whole Blood", 24, buildNow()]
    );
    profile = { id: created.id };
  }

  await run(
    `UPDATE tests
     SET name = ?, code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1
     WHERE id = ?`,
    [profileName, "HBTLCDLCESR", "Profile", "Whole Blood", 24, profile.id]
  );

  const componentNames = [
    "Hb(Haemoglobin)",
    "Total Leucocyte Count (TLC / TC / WBC)",
    "Differential Leucocyte Count (DLC)",
    "ESR (Erythrocyte Sedimentation Rate)",
  ];

  for (const [index, componentName] of componentNames.entries()) {
    const component = await get(
      "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) AND active = 1 ORDER BY id ASC LIMIT 1",
      [componentName]
    );
    if (!component) {
      throw new Error(`Unable to configure ${profileName}: missing component ${componentName}`);
    }

    await run(
      `INSERT INTO test_bundle_items (bundle_test_id, component_test_id, display_order)
       VALUES (?, ?, ?)
       ON CONFLICT(bundle_test_id, component_test_id) DO UPDATE SET display_order = excluded.display_order`,
      [profile.id, component.id, index + 1]
    );
  }
}

async function ensureBloodGroupTestConfiguration() {
  let bloodGroupTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Blood Group"]
  ) || await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Blood Group ABO & Rh (D) factor"]
  );

  if (!bloodGroupTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Blood Group", "BLO6578", "Hematology", "Blood", 1, buildNow()]
    );
    bloodGroupTest = { id: created.id };
  }

  await run(
    `UPDATE tests
     SET name = ?, code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1
     WHERE id = ?`,
    ["Blood Group", "BLO6578", "Hematology", "Blood", 1, bloodGroupTest.id]
  );

  const aboGroup = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) LIKE ?
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [bloodGroupTest.id, "%abo%"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [bloodGroupTest.id]
  );

  if (aboGroup) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["ABO Group", "", "", aboGroup.id]
    );
  } else {
    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [bloodGroupTest.id, "ABO Group", "", ""]
    );
  }

  const rhFactor = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) LIKE ?
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [bloodGroupTest.id, "%rh%"]
  );

  if (rhFactor) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 2
       WHERE id = ?`,
      ["Rh Factor", "", "", rhFactor.id]
    );
  } else {
    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 2)`,
      [bloodGroupTest.id, "Rh Factor", "", ""]
    );
  }
}

async function ensureDDimerTestConfiguration() {
  let dDimerTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["D-Dimer"]
  ) || await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["D DIMER TEST"]
  );

  if (!dDimerTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["D-Dimer", "DXD1113", "Hematology", "Citrated Plasma", 24, buildNow()]
    );
    dDimerTest = { id: created.id };
  }

  await run(
    `UPDATE tests
     SET name = ?, code = ?, category = ?, sample_type = ?, active = 1
     WHERE id = ?`,
    ["D-Dimer", "DXD1113", "Hematology", "Citrated Plasma", dDimerTest.id]
  );

  const dDimerParameter = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) LIKE ?
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [dDimerTest.id, "%dimer%"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [dDimerTest.id]
  );

  if (dDimerParameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["D-DIMER, QUANTITATIVE", "mg/mL DDU", "< 243.00", dDimerParameter.id]
    );
  } else {
    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [dDimerTest.id, "D-DIMER, QUANTITATIVE", "mg/mL DDU", "< 243.00"]
    );
  }
}

async function ensureSickleCellMutationAnalysisTestConfiguration() {
  let sickleCellMutationTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Sickle Cell Anemia Mutation Analysis"]
  );

  if (!sickleCellMutationTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Sickle Cell Anemia Mutation Analysis", "SCM4706", "Molecular Genetics", "Blood", 72, buildNow()]
    );
    sickleCellMutationTest = { id: created.id };
  }

  await run(
    `UPDATE tests
     SET name = ?, code = ?, category = ?, sample_type = ?, turnaround_hours = ?, active = 1
     WHERE id = ?`,
    ["Sickle Cell Anemia Mutation Analysis", "SCM4706", "Molecular Genetics", "Blood", 72, sickleCellMutationTest.id]
  );

  const mutationParameter = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) LIKE ?
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [sickleCellMutationTest.id, "%mutation%"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [sickleCellMutationTest.id]
  );

  if (mutationParameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["SICKLE CELL ANEMIA MUTATION ANALYSIS", "", "Negative", mutationParameter.id]
    );
  } else {
    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [sickleCellMutationTest.id, "SICKLE CELL ANEMIA MUTATION ANALYSIS", "", "Negative"]
    );
  }
}

async function ensureClottingTimeTestConfiguration() {
  const clottingTimeTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["CT (Clotting Time)"]
  );
  if (!clottingTimeTest) return;

  await run(
    "UPDATE tests SET sample_type = ? WHERE id = ?",
    ["Whole Blood", clottingTimeTest.id]
  );

  const parameter = await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [clottingTimeTest.id]
  );
  if (parameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["CLOTTING TIME (CT)", "minutes", "3 - 10", parameter.id]
    );
    return;
  }

  await run(
    `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
     VALUES (?, ?, ?, ?, 1)`,
    [clottingTimeTest.id, "CLOTTING TIME (CT)", "minutes", "3 - 10"]
  );
}

async function ensureBleedingTimeTestConfiguration() {
  let bleedingTimeTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["BT (Bleeding Time)"]
  ) || await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Bleeding Time (BT)"]
  );

  if (!bleedingTimeTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["BT (Bleeding Time)", "BTX4184", "Hematology", "Whole Blood", 1, buildNow()]
    );
    bleedingTimeTest = { id: created.id };
  }

  await run(
    "UPDATE tests SET sample_type = ?, turnaround_hours = ? WHERE id = ?",
    ["Whole Blood", 1, bleedingTimeTest.id]
  );

  const parameter = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [bleedingTimeTest.id, "BLEEDING TIME (BT)"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [bleedingTimeTest.id]
  );

  if (parameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["BLEEDING TIME (BT)", "minutes", "2 - 7", parameter.id]
    );
    return;
  }

  await run(
    `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
     VALUES (?, ?, ?, ?, 1)`,
    [bleedingTimeTest.id, "BLEEDING TIME (BT)", "minutes", "2 - 7"]
  );
}

async function addBtCtPanel() {
  const { btCtNames, isBtCtPanel } = require('../../frontend/scripts/catalogueSearch');
  const compact = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const catalogue = await all(`SELECT id, name, code, sample_type, active, price,
    TRIM(COALESCE(report_body, '')) <> '' AS custom_body,
    EXISTS (SELECT 1 FROM test_bundle_items WHERE bundle_test_id = tests.id) AS is_bundle
    FROM tests ORDER BY active DESC, id`);
  const existing = catalogue.find(isBtCtPanel);
  const fields = getFallbackReportParameters({ name: btCtNames[0] });
  const aliases = [
    ['bt', 'bleedingtime', 'bleedingtimebt', 'btbleedingtime'],
    ['ct', 'clottingtime', 'clottingtimect', 'ctclottingtime'],
  ];
  const parameters = id => all('SELECT * FROM test_parameters WHERE test_id=? ORDER BY display_order, id', [id]);
  let panel = existing;
  let loneField;
  if (panel) {
    if (!panel.active || panel.custom_body) return;
    const current = await parameters(panel.id);
    if (current.length > 1) return;
    const row = current[0];
    // The old batch importer wrote a generic Result with N/A for unit and range.
    // An older legacy import could also resolve this panel to clotting time alone.
    if (row) {
      const placeholder = ['result', 'resultfindings'].includes(compact(row.parameter_name))
        && [row.unit, row.normal_range].every(value => ['', 'na'].includes(compact(value)))
        && !row.reference_value_customized && row.bold_lower_limit == null && row.bold_upper_limit == null;
      if (aliases.some(names => names.includes(compact(row.parameter_name)))) loneField = row;
      if ((!placeholder && !loneField) || row.entry_mode === 'calculated' || row.calculation_formula) return;
    }
    // A saved generic value cannot safely be assigned to either of the two times.
    // Leave the original definition and its historical results together.
    if (!loneField && await get(`SELECT 1 FROM visit_tests vt JOIN results r ON r.visit_test_id=vt.id
      WHERE vt.test_id=? LIMIT 1`, [panel.id])) panel = null;
  }

  await transaction(async () => {
    if (!panel) {
      const name = btCtNames.find(label => !catalogue.some(test => compact(test.name) === compact(label)));
      if (!name) return;
      const code = catalogue.some(test => compact(test.code) === 'btct') ? null : 'BTCT';
      panel = await run(`INSERT INTO tests(name,code,category,sample_type,price,turnaround_hours,active,created_at)
        VALUES (?,?,'Hematology','Whole Blood',?,1,1,?)`, [name, code, existing?.price ?? 0, buildNow()]);
    } else {
      if (!loneField) await run('DELETE FROM test_parameters WHERE test_id=?', [panel.id]);
      if (['', 'na'].includes(compact(panel.sample_type))) {
        await run("UPDATE tests SET sample_type='Whole Blood' WHERE id=?", [panel.id]);
      }
    }
    for (const [i, field] of fields.entries()) {
      const matches = name => aliases[i].includes(compact(name));
      if (loneField && matches(loneField.parameter_name)) {
        await run('UPDATE test_parameters SET display_order=? WHERE id=?', [i + 1, loneField.id]);
        continue;
      }
      // Inherit local intervals once. A separate coagulation profile can have different settings.
      const single = catalogue.find(test => test.active && !test.is_bundle && matches(test.name)
        && ['blood', 'wholeblood'].includes(compact(test.sample_type)));
      const source = single && (await parameters(single.id)).find(row => matches(row.parameter_name));
      const limits = parseSimpleReferenceLimits(field.normalRange);
      await run(`INSERT INTO test_parameters(test_id,parameter_name,unit,normal_range,reference_value_customized,
        bold_lower_limit,bold_upper_limit,entry_mode,display_order) VALUES (?,?,?,?,?,?,?,'manual',?)`,
        [panel.id, field.parameterName, source?.unit ?? field.unit, source?.normal_range ?? field.normalRange,
          source?.reference_value_customized ?? 0, source ? source.bold_lower_limit : limits?.lower,
          source ? source.bold_upper_limit : limits?.upper, i + 1]);
    }
  });
}

async function ensureCoagulationProfileTestConfiguration() {
  let coagulationProfile = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Coagulation Profile"]
  );

  if (!coagulationProfile) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Coagulation Profile", "COA4658", "Hematology", "Citrated Plasma", 24, buildNow()]
    );
    coagulationProfile = { id: created.id };
  }

  await run(
    "UPDATE tests SET sample_type = ?, turnaround_hours = ? WHERE id = ?",
    ["Citrated Plasma", 24, coagulationProfile.id]
  );

  const parameters = [
    { name: "BLEEDING TIME (BT)", unit: "min.", range: "3 - 10" },
    { name: "CLOTTING TIME (CT)", unit: "min.", range: "2 - 7" },
    { name: "PROTHROMBIN TIME (PT)", unit: "sec.", range: "10.3 - 12.8" },
    { name: "ACTIVATED PARTIAL THROMBOPLASTIN TIME (APTT)", unit: "sec.", range: "25 - 37" },
  ];

  for (const [index, definition] of parameters.entries()) {
    let parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [coagulationProfile.id, definition.name]
    );

    if (!parameter && index === 0) {
      parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [coagulationProfile.id, "Result"]
      );
    }

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = ?, normal_range = ?, display_order = ?
         WHERE id = ?`,
        [definition.name, definition.unit, definition.range, index + 1, parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, ?)`,
      [coagulationProfile.id, definition.name, definition.unit, definition.range, index + 1]
    );
  }
}

async function ensureFactorVTestConfiguration() {
  let factorVTests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)
     ORDER BY id ASC`,
    ["Factor V", "Factor V Deficiency"]
  );

  if (!factorVTests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Factor V", "FV4706", "Hematology", "Plasma", 8, buildNow()]
    );
    factorVTests = [{ id: created.id }];
  }

  for (const factorVTest of factorVTests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["Plasma", 8, factorVTest.id]
    );

    const parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [factorVTest.id, "FACTOR V, FUNCTIONAL"]
    ) || await get(
      "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
      [factorVTest.id]
    );

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
         WHERE id = ?`,
        ["FACTOR V, FUNCTIONAL", "%", "70.00 - 120.00", parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [factorVTest.id, "FACTOR V, FUNCTIONAL", "%", "70.00 - 120.00"]
    );
  }
}

async function ensureFactorViiTestConfiguration() {
  let factorViiTests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) LIKE ? AND LOWER(name) NOT LIKE ?
     ORDER BY id ASC`,
    ["factor vii%", "factor viii%"]
  );

  if (!factorViiTests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Factor VII", "FVII4706", "Hematology", "Plasma", 8, buildNow()]
    );
    factorViiTests = [{ id: created.id }];
  }

  for (const factorViiTest of factorViiTests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ? WHERE id = ?",
      ["Plasma", 8, factorViiTest.id]
    );

    const parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [factorViiTest.id, "FACTOR VII, FUNCTIONAL"]
    ) || await get(
      "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
      [factorViiTest.id]
    );

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
         WHERE id = ?`,
        ["FACTOR VII, FUNCTIONAL", "%", "70.00 - 120.00", parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [factorViiTest.id, "FACTOR VII, FUNCTIONAL", "%", "70.00 - 120.00"]
    );
  }
}

async function ensureFactorIxTestConfiguration() {
  let factorIxTests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) LIKE ?
     ORDER BY id ASC`,
    ["factor ix%"]
  );

  if (!factorIxTests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Factor IX", "FIX4706", "Hematology", "Plasma", 8, buildNow()]
    );
    factorIxTests = [{ id: created.id }];
  }

  for (const factorIxTest of factorIxTests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ?, active = 1 WHERE id = ?",
      ["Plasma", 8, factorIxTest.id]
    );

    const parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [factorIxTest.id, "FACTOR IX, FUNCTIONAL"]
    ) || await get(
      "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
      [factorIxTest.id]
    );

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
         WHERE id = ?`,
        ["FACTOR IX, FUNCTIONAL", "%", "70.00 - 120.00", parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [factorIxTest.id, "FACTOR IX, FUNCTIONAL", "%", "70.00 - 120.00"]
    );
  }
}

async function ensureFactorXiTestConfiguration() {
  let factorXiTests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) LIKE ? AND LOWER(name) NOT LIKE ? AND LOWER(name) NOT LIKE ?
     ORDER BY id ASC`,
    ["factor xi%", "factor xii%", "factor xiii%"]
  );

  if (!factorXiTests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Factor XI", "FXI4706", "Hematology", "Plasma", 8, buildNow()]
    );
    factorXiTests = [{ id: created.id }];
  }

  for (const factorXiTest of factorXiTests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ? WHERE id = ?",
      ["Plasma", 8, factorXiTest.id]
    );

    const parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [factorXiTest.id, "FACTOR XI, FUNCTIONAL"]
    ) || await get(
      "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
      [factorXiTest.id]
    );

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
         WHERE id = ?`,
        ["FACTOR XI, FUNCTIONAL", "%", "70.00 - 120.00", parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [factorXiTest.id, "FACTOR XI, FUNCTIONAL", "%", "70.00 - 120.00"]
    );
  }
}

async function ensureFactorXTestConfiguration() {
  let factorXTests = await all(
    `SELECT id FROM tests
     WHERE LOWER(name) LIKE ? AND LOWER(name) NOT LIKE ? AND LOWER(name) NOT LIKE ? AND LOWER(name) NOT LIKE ?
     ORDER BY id ASC`,
    ["factor x%", "factor xi%", "factor xii%", "factor xiii%"]
  );

  if (!factorXTests.length) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Factor X", "FX4706", "Hematology", "Plasma", 8, buildNow()]
    );
    factorXTests = [{ id: created.id }];
  }

  for (const factorXTest of factorXTests) {
    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ? WHERE id = ?",
      ["Plasma", 8, factorXTest.id]
    );

    const parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [factorXTest.id, "FACTOR X, FUNCTIONAL"]
    ) || await get(
      "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
      [factorXTest.id]
    );

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
         WHERE id = ?`,
        ["FACTOR X, FUNCTIONAL", "%", "70.00 - 120.00", parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [factorXTest.id, "FACTOR X, FUNCTIONAL", "%", "70.00 - 120.00"]
    );
  }
}

async function ensureFactorViiiTestConfiguration() {
  let factorViiiTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Factor VIII (Antihemophilic Factor A)"]
  );
  if (!factorViiiTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Factor VIII (Antihemophilic Factor A)", "PF065", "Hematology", "Plasma", 8, buildNow()]
    );
    factorViiiTest = { id: created.id };
  }

  await run(
    "UPDATE tests SET sample_type = ?, turnaround_hours = ? WHERE id = ?",
    ["Plasma", 8, factorViiiTest.id]
  );

  const parameter = await get(
    `SELECT id FROM test_parameters
     WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
     ORDER BY display_order ASC, id ASC LIMIT 1`,
    [factorViiiTest.id, "FACTOR VIII, FUNCTIONAL / ACTIVITY (FVIII:C)"]
  ) || await get(
    "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
    [factorViiiTest.id]
  );

  if (parameter) {
    await run(
      `UPDATE test_parameters
       SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
       WHERE id = ?`,
      ["FACTOR VIII, FUNCTIONAL / ACTIVITY (FVIII:C)", "%", "50.00 - 150.00", parameter.id]
    );
    return;
  }

  await run(
    `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
     VALUES (?, ?, ?, ?, 1)`,
    [factorViiiTest.id, "FACTOR VIII, FUNCTIONAL / ACTIVITY (FVIII:C)", "%", "50.00 - 150.00"]
  );
}

async function ensureFactorXiiAndXiiiTestConfigurations() {
  const configurations = [
    {
      name: "Factor XII Deficiency",
      code: "PF003",
      parameterName: "FACTOR XII, FUNCTIONAL",
      unit: "%",
      normalRange: "70.00 - 120.00",
    },
    {
      name: "Factor XIII Deficiency",
      code: "PF004",
      parameterName: "FACTOR XIII, FUNCTIONAL, QUALITATIVE",
      unit: "",
      normalRange: "",
    },
  ];

  for (const configuration of configurations) {
    let test = await get(
      "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
      [configuration.name]
    );
    if (!test) {
      const created = await run(
        `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
         VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
        [configuration.name, configuration.code, "Hematology", "Plasma", 8, buildNow()]
      );
      test = { id: created.id };
    }

    await run(
      "UPDATE tests SET sample_type = ?, turnaround_hours = ? WHERE id = ?",
      ["Plasma", 8, test.id]
    );

    const parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [test.id, configuration.parameterName]
    ) || await get(
      "SELECT id FROM test_parameters WHERE test_id = ? ORDER BY display_order ASC, id ASC LIMIT 1",
      [test.id]
    );

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = ?, normal_range = ?, display_order = 1
         WHERE id = ?`,
        [configuration.parameterName, configuration.unit, configuration.normalRange, parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, ?, ?, 1)`,
      [test.id, configuration.parameterName, configuration.unit, configuration.normalRange]
    );
  }
}

async function ensurePeripheralBloodSmearTestConfiguration() {
  let peripheralSmearTest = await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Peripheral Blood Smear Examination"]
  ) || await get(
    "SELECT id FROM tests WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1",
    ["Peripheral Smear"]
  );

  if (!peripheralSmearTest) {
    const created = await run(
      `INSERT INTO tests (name, code, category, sample_type, price, turnaround_hours, active, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 1, ?)`,
      ["Peripheral Blood Smear Examination", "PBS001", "Hematology", "Blood", 24, buildNow()]
    );
    peripheralSmearTest = { id: created.id };
  }

  await run(
    "UPDATE tests SET name = ?, sample_type = ? WHERE id = ?",
    ["Peripheral Blood Smear Examination", "Blood", peripheralSmearTest.id]
  );

  const parameterDefinitions = [
    { name: "RBC Morphology", order: 1 },
    { name: "WBC Morphology", order: 2 },
    { name: "Platelets", order: 3 },
  ];

  for (const definition of parameterDefinitions) {
    let parameter = await get(
      `SELECT id FROM test_parameters
       WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
       ORDER BY display_order ASC, id ASC LIMIT 1`,
      [peripheralSmearTest.id, definition.name]
    );

    if (!parameter && definition.order === 1) {
      parameter = await get(
        `SELECT id FROM test_parameters
         WHERE test_id = ? AND LOWER(parameter_name) = LOWER(?)
         ORDER BY display_order ASC, id ASC LIMIT 1`,
        [peripheralSmearTest.id, "Result"]
      );
    }

    if (parameter) {
      await run(
        `UPDATE test_parameters
         SET parameter_name = ?, unit = '', normal_range = '', display_order = ?
         WHERE id = ?`,
        [definition.name, definition.order, parameter.id]
      );
      continue;
    }

    await run(
      `INSERT INTO test_parameters (test_id, parameter_name, unit, normal_range, display_order)
       VALUES (?, ?, '', '', ?)`,
      [peripheralSmearTest.id, definition.name, definition.order]
    );
  }
}

async function ensureUserDefaults() {
  const users = await all("SELECT id, role, permissions, access_controls, employee_code FROM users");

  for (const user of users) {
    // Saved permission lists, including [], are authoritative. Role defaults
    // are only for users that have never had an explicit list saved.
    if (!user.permissions) {
      await run("UPDATE users SET permissions = ? WHERE id = ?", [
        JSON.stringify(ROLE_PERMISSION_DEFAULTS[user.role] || []),
        user.id,
      ]);
    }

    if (!user.employee_code) {
      await run("UPDATE users SET employee_code = ? WHERE id = ?", [
        `EMP-${String(user.role || "staff").slice(0, 3).toUpperCase()}-${String(user.id).padStart(3, "0")}`,
        user.id,
      ]);
    }

    if (!user.access_controls) {
      await run("UPDATE users SET access_controls = ? WHERE id = ?", [
        JSON.stringify(ROLE_ACCESS_CONTROL_DEFAULTS[user.role] || {}),
        user.id,
      ]);
    }
  }

  // Ensure CT Scan technician role is respected in permissions if missing
  await run(`
    UPDATE users 
    SET permissions = ?, access_controls = ?
    WHERE role = ? AND (permissions IS NULL OR access_controls IS NULL)
  `, [
    JSON.stringify(ROLE_PERMISSION_DEFAULTS[ROLES.CT_TECHNICIAN]),
    JSON.stringify(ROLE_ACCESS_CONTROL_DEFAULTS[ROLES.CT_TECHNICIAN]),
    ROLES.CT_TECHNICIAN
  ]);
}

// Earlier releases used the general enter_results key for blood-result entry.
// Preserve access only for administrative and blood technician accounts that
// already had that specific capability. Diagnostic modality accounts are kept
// out of the blood workflow until an administrator grants it explicitly.
async function grantLegacyBloodResultEntryPermission() {
  const users = await all(
    "SELECT id, role, permissions FROM users WHERE role IN (?, ?, ?)",
    [ROLES.SUPERADMIN, ROLES.ADMIN, ROLES.BLOOD_SAMPLE_TECHNICIAN],
  );

  for (const user of users) {
    let permissions;
    try {
      permissions = JSON.parse(user.permissions || "[]");
    } catch {
      continue;
    }
    if (!Array.isArray(permissions)
      || permissions.includes(PERMISSIONS.ENTER_BLOOD_RESULTS)
      || !permissions.includes(PERMISSIONS.ENTER_RESULTS)) {
      continue;
    }

    permissions.push(PERMISSIONS.ENTER_BLOOD_RESULTS);
    await run("UPDATE users SET permissions = ? WHERE id = ?", [
      JSON.stringify(permissions),
      user.id,
    ]);
  }
}

async function initializeDatabase() {
  const catalogueProtection = require('./catalogueProtection').createCatalogueProtection({ get, run, transaction });
  try {
    await createTables();
    if (process.env.LAB_LMS_FRESH_CATALOGUE !== "1") await catalogueProtection.begin();
    // Preserve the report body that existed before editor customisation was
    // introduced. Restore default can then safely return to that format.
    await run(`
      UPDATE tests
      SET default_report_body = report_body
      WHERE default_report_body IS NULL
        AND TRIM(COALESCE(report_body, '')) <> ''
    `);
    await seedAdmin();
    await seedDoctors();
    await seedTests();
    await seedAssociates();
    await seedPathologyReportCatalog();
    await ensureReferencedReportTestConfigurations();
    await ensureAdditionalClinicalPathologyReportTestConfigurations();
    await ensureRtPcrTestConfiguration();
    await ensureTpmtGenotypingTestConfiguration();
    await ensureCysticFibrosisNewbornScreenTestConfiguration();
    await ensureKftTestConfiguration();
    await ensureFactorIiTestConfiguration();
    await ensureKaryotypeTestConfiguration();
    await ensureKaryotypingChromosomalAnalysisConfiguration();
    await ensureKaryotypingWithCBandingConfiguration();
    await ensureLipidProfileTestConfiguration();
    await ensureTotalLipidTestConfiguration();
    await ensureTotalProteinTestConfiguration();
    await ensureLipidComprehensiveProfileTestConfiguration();
    await ensureLipoproteinTestConfiguration();
    await ensureLipoproteinProfileTestConfiguration();
    await ensureLithiumTestConfiguration();
    await ensureLftTestConfiguration();
    await ensureAgRatioTestConfiguration();
    await ensureAnfQualitativeTestConfiguration();
    await ensureProstaticAcidPhosphataseTestConfiguration();
    await ensureTotalAcidPhosphataseTestConfiguration();
    await ensureAldehydeTestConfiguration();
    await ensureAldosteroneTestConfiguration();
    await ensureBloodAllergyTestConfiguration();
    await ensureDrugAllergyTestConfiguration();
    await ensureRandomUrineAlphaAmylaseTestConfiguration();
    await ensureTimedUrineAmylaseTestConfiguration();
    await ensureAmmoniaTestConfiguration();
    await ensureAndrogenPanelTestConfiguration();
    await ensureAndrostenedioneTestConfiguration();
    await ensureComprehensiveAnemiaProfileTestConfiguration();
    await ensureAnemiaScreeningProfileTestConfiguration();
    await ensureAntenatalProfileTestConfiguration();
    await ensureAntiTpoTestConfiguration();
    await ensureAntiTgTestConfiguration();
    await ensureAntiInsulinAntibodyTestConfiguration();
    await ensureAntiLeptospiraAntibodyTestConfiguration();
    await ensureAntiMicrosomalAntibodyTestConfiguration();
    await ensureAntiDsDnaAntibodyTestConfiguration();
    await ensureAntiSsDnaAntibodyTestConfiguration();
    await ensureAntiHistoneAntibodyTestConfiguration();
    await ensureAntiRibosomalPAntibodyTestConfiguration();
    await ensureAntiCcpAbTestConfiguration();
    await ensureAntiSpermAntibodyTestConfiguration();
    await ensureApolipoproteinA1TestConfiguration();
    await ensureUrineArsenicTestConfiguration();
    await ensureArthritisProfileTestConfiguration();
    await ensureAsciticFluidGramStainTestConfiguration();
    await ensureAsciticFluidTotalProteinTestConfiguration();
    await ensureBactecAerobicCultureTestConfiguration();
    await ensureBactecAnaerobicCultureTestConfiguration();
    await ensureBronchialPapCytologyTestConfigurations();
    await ensureCervicalPapSmearTestConfiguration();
    await ensureUlcerSmearPapTestConfiguration();
    await ensureUrineAcetoneTestConfiguration();
    await ensure24HourUrineUreaTestConfiguration();
    await ensure24HourUrineUricAcidTestConfiguration();
    await ensureUrinary17KetosteroidTestConfiguration();
    await ensureUrinaryVmaTestConfiguration();
    await ensureUrineObtThreeDayTestConfiguration();
    await ensureUrinePorphobilinogenTestConfiguration();
    await ensureUrinePregnancyTestConfiguration();
    await ensureUrineProteinAlbuminTestConfiguration();
    await ensure24HourUrineProteinTestConfiguration();
    await ensureUrineRoutineTestConfiguration();
    await ensureUrineReducingSubstancesTestConfiguration();
    await ensureUrineSugarTestConfiguration();
    await ensureUrineUrobilinogenTestConfiguration();
    await ensureUrinePhTestConfiguration();
    await ensureUroflowmetryTestConfiguration();
    await ensureVaginalCervicalSwabTestConfiguration();
    await ensureVaginalSwabAfbStainTestConfiguration();
    await ensureVaginalSwabGramStainTestConfiguration();
    await ensureValproateLevelTestConfiguration();
    await ensureVanDenBerghReactionTestConfiguration();
    await ensureWeilFelixTestConfiguration();
    await ensureWellWomenProfileTestConfiguration();
    await ensureWoundSwabAfbStainTestConfiguration();
    await ensureWoundSwabGramStainTestConfiguration();
    await ensure17HydroxyprogesteroneTestConfiguration();
    await ensureRandomUrineUricAcidTestConfiguration();
    await ensureUrethralDischargeCultureSensitivityTestConfiguration();
    await ensureCervicalSwabGramStainTestConfiguration();
    await ensureCervicalSwabAfbStainTestConfiguration();
    await ensureChikungunyaIggTestConfiguration();
    await ensureChikungunyaIgmTestConfiguration();
    await ensureChlamydiaAntibodyIggIgmTestConfiguration();
    await ensureChlamydiaAntigenTestConfiguration();
    await ensureRandomUrineChlorideTestConfiguration();
    await ensureSerumChlorideTestConfiguration();
    await ensure24HourUrineChlorideTestConfiguration();
    await ensureTotalCholesterolTestConfiguration();
    await ensureAnticardiolipinIgaTestConfiguration();
    await ensureAnticardiolipinIgaIggPanelTestConfiguration();
    await ensureAnticardiolipinIgaIgmPanelTestConfiguration();
    await ensureAnticardiolipinIggIgmPanelTestConfiguration();
    await ensureAnticardiolipinIggTestConfiguration();
    await ensureAnticardiolipinIgmTestConfiguration();
    await ensureApolipoproteinBTestConfiguration();
    await ensureAsciticFluidAnalysisTestConfiguration();
    await ensureSerumBicarbonateTestConfiguration();
    await ensureBilirubinFractionationTestConfiguration();
    await ensureMediumSectionBiopsyTestConfiguration();
    await ensureSmallSectionBiopsyTestConfiguration();
    await ensureBloodCultureSensitivityTestConfiguration();
    await ensureBodyFluidCultureSensitivityTestConfiguration();
    await ensureBodyFluidTotalProteinTestConfiguration();
    await ensureJointFluidProteinTestConfiguration();
    await ensureBodyFluidChlorideTestConfiguration();
    await ensureJointFluidChlorideTestConfiguration();
    await ensureCsfFluidChlorideTestConfiguration();
    await ensureCsfFluidProteinTestConfiguration();
    await ensureCsfFluidSpecificGravityTestConfiguration();
    await ensureCsfFluidGlucoseTestConfiguration();
    await ensureJointFluidSugarTestConfiguration();
    await ensureKahnTestConfiguration();
    await ensureKalaAzarRapidTestConfiguration();
    await ensureLeishmaniaKalaAzarAntibodyIggTestConfiguration();
    await ensureLeishmaniaKalaAzarAntibodyIgmTestConfiguration();
    await ensureLeptospiraAntibodiesIggIgmTestConfiguration();
    await ensureLeptospiraAntibodyIggTestConfiguration();
    await ensureLeptospiraAntibodyIgmTestConfiguration();
    await ensureUrineCalcium24HourTestConfiguration();
    await ensureCapillaryFragilityTestConfiguration();
    await ensureCardiacProfileTestConfiguration();
    await ensureColorectalCancerMonitorProfileTestConfiguration();
    await ensureLiverBiopsyTestConfiguration();
    await ensureLiverCancerMonitorProfileTestConfiguration();
    await ensureLupusAnticoagulantTestConfiguration();
    await ensureMdmaScreenTestConfiguration();
    await ensureUrineMagnesiumTestConfiguration();
    await ensureMalariaPanPfAntigenTestConfiguration();
    await ensureMalariaProfileTestConfiguration();
    await ensureMaleInfertilityProfileTestConfiguration();
    await ensureManganeseTestConfiguration();
    await ensureMeaslesRubeolaIggTestConfiguration();
    await ensureMeaslesRubeolaIgmTestConfiguration();
    await ensureMenstrualBloodTbPcrTestConfiguration();
    await ensureMicrofilariaTestConfiguration();
    await ensureMicroalbuminUrineTestConfiguration();
    await ensureNasalSwabGramStainTestConfiguration();
    await ensureOncologyProfileTestConfiguration();
    await ensureOptimalItAntigenTestConfiguration();
    await ensureOsmoticFragilityTestConfiguration();
    await ensureOvarianFunctionProfileTestConfiguration();
    await ensureAdditionalProfileReportConfigurations();
    await ensurePusAfbStainTestConfiguration();
    await ensurePusCultureSensitivityTestConfiguration();
    await ensureAnySiteSwabCultureSensitivityConfiguration();
    await ensurePusGramStainTestConfiguration();
    await ensurePeritonealFluidChlorideTestConfiguration();
    await ensurePeritonealFluidGramStainTestConfiguration();
    await ensurePeritonealFluidLdhTestConfiguration();
    await ensurePeritonealFluidProteinTestConfiguration();
    await ensurePeritonealFluidSugarTestConfiguration();
    await ensurePeritonealFluidSpecificGravityTestConfiguration();
    await ensurePertussisTestConfiguration();
    await ensurePhenytoinTestConfiguration();
    await ensurePhospholipidTestConfiguration();
    await ensurePhospholipidAntibodyIgGTestConfiguration();
    await ensurePhospholipidAntibodyIgMTestConfiguration();
    await ensureUrinePhosphorus24HourTestConfiguration();
    await ensureOxygenContentTestConfiguration();
    await ensurePleuralFluidSpecificGravityTestConfiguration();
    await ensurePleuralFluidProteinTestConfiguration();
    await ensurePleuralFluidSugarTestConfiguration();
    await ensurePostCoitalTestConfiguration();
    await ensureUrinePotassium24HourTestConfiguration();
    await ensureRandomUrinePotassiumTestConfiguration();
    await ensurePreEmploymentCheckUpConfiguration();
    await ensureOralPrecancerEarlyDetectionConfiguration();
    await ensurePregnancyElisaTestConfiguration();
    await ensureRbcWbcMorphologyConfiguration();
    await ensureRbcFragilityTestConfiguration();
    await ensureRectalSwabGramStainConfiguration();
    await ensureRenalKidneyProfileConfiguration();
    await ensureRespiratorySyncytialVirusConfiguration();
    await ensureHistologySlideReviewConfiguration();
    await ensureRheumaticFeverProfileConfiguration();
    await ensureRheumatoidProfileConfiguration();
    await ensureRubellaIggConfiguration();
    await ensureShbgConfiguration();
    await ensureSemenCultureConfiguration();
    await ensureSeminalFluidCultureSensitivityConfiguration();
    await ensureSputumCultureSensitivityConfiguration();
    await ensureSputumCultureNonAfbConfiguration();
    await ensureSputumGramStainConfiguration();
    await ensureSputumRespiratoryExaminationConfiguration();
    await ensureStoneAnalysisConfiguration();
    await ensureStoolObtConfiguration();
    await ensureStoolObtRoutineExaminationThreeDayConfiguration();
    await ensureStoolOpcConfiguration();
    await ensureStoolRoutineExaminationReducingSubstancesPhConfiguration();
    await ensureSeminalFluidGramStainConfiguration();
    await ensureSeminalGermCellStudyConfiguration();
    await ensureSerologyViralMarkerConfiguration();
    await ensureSexChromatinStudyConfiguration();
    await ensureSolubleLiverAntigenAntibodyConfiguration();
    await ensureSpirometryConfiguration();
    await ensureSemenFructoseConfiguration();
    await ensureSeminalFluidAfbStainConfiguration();
    await ensurePreOperativeProfileConfiguration();
    await ensurePreCathProfileConfiguration();
    await ensurePreMarriageProfileConfiguration();
    await ensureComplementFixationTestConfiguration();
    await ensureBilateralConjunctivalSwabTestConfiguration();
    await ensureRightConjunctivalSwabCultureTestConfiguration();
    await ensureConjunctivalSwabCultureTestConfiguration();
    await ensureCeruloplasminTestConfiguration();
    await ensureUrineCopper24HourTestConfiguration();
    await ensureRandomUrineCopperTestConfiguration();
    await ensureEveningCortisolTestConfiguration();
    await ensureMidnightCortisolTestConfiguration();
    await ensureMorningEveningCortisolTestConfiguration();
    await ensureMorningCortisolTestConfiguration();
    await ensureMorningEveningMidnightCortisolTestConfiguration();
    await ensureCryoglobulinsScreeningTestConfiguration();
    await ensureGndCultureTestConfiguration();
    await ensureGonorrheaTestConfiguration();
    await ensureUrethralDischargeGramStainTestConfiguration();
    await ensureGeneralGramStainTestConfiguration();
    await ensureGeneralHealthCheckUpTestConfiguration();
    await ensureCysticFibrosisGeneMutationTestConfiguration();
    await ensureCmvIggTestConfiguration();
    await ensureCsfFluidAfbStainTestConfiguration();
    await ensureThroatSwabAfbTestConfiguration();
    await ensureUrethralSwabAfbTestConfiguration();
    await ensureCsfFluidGramStainTestConfiguration();
    await ensureJointFluidGramStainTestConfiguration();
    await ensureBodyFluidBiochemistryTestConfiguration();
    await ensureBodyFluidSpecificGravityTestConfiguration();
    await ensureJointFluidSpecificGravityTestConfiguration();
    await ensureCpkWithCkMbTestConfiguration();
    await ensureCmvIgmIggTestConfiguration();
    await ensureComplementC3TestConfiguration();
    await ensureComplementC4TestConfiguration();
    await ensureCancaAntiPr3TestConfiguration();
    await ensureCreatinineClearanceTestConfiguration();
    await ensureCd3LymphocyteTestConfiguration();
    await ensureCd4LymphocyteTestConfiguration();
    await ensureBronchialWashingCultureSensitivityTestConfiguration();
    await ensureBoneMarrowAspirationCytologyTestConfiguration();
    await ensureBoneMarrowCytologyTestConfiguration();
    await ensureHba1cTestConfiguration();
    await ensureVitaminDTestConfiguration();
    await ensureVitaminCTestConfiguration();
    await ensureVitaminB12TestConfiguration();
    await ensureRandomBloodSugarTestConfiguration();
    await ensureFastingBloodSugarTestConfiguration();
    await ensureFastingPostPrandialBloodSugarTestConfiguration();
    await ensurePairedBiochemistryTests();
    await ensureBTypeNatriureticPeptideTestConfiguration();
    await ensureDigoxinTestConfiguration();
    await ensureCreatineKinaseTestConfiguration();
    await ensureBeta2MicroglobulinTestConfiguration();
    await ensureAltSgptTestConfiguration();
    await ensureDnphTestConfiguration();
    await ensureDiabeticProfileTestConfiguration();
    await ensureExtendedDiabeticProfileTestConfiguration();
    await ensureDiabeticRenalProfileTestConfiguration();
    await ensureEarSwabGramStainTestConfiguration();
    await ensureThroatSwabGramStainTestConfiguration();
    await ensureEarSwabAfbStainTestConfiguration();
    await ensureFshPrlTestConfiguration();
    await ensureFshLhPrlTestConfiguration();
    await ensureLhFshTestConfiguration();
    await ensureLhPrlTestConfiguration();
    await ensureLeadLevelTestConfiguration();
    await ensureFactorIiMutationTestConfiguration();
    await ensureFactorViiiImmunodepletedTestConfiguration();
    await ensureFemaleInfertilityProfileTestConfiguration();
    await ensureFernTestConfiguration();
    await ensureWuchereriaBancroftiAntigenTestConfiguration();
    await ensureFilariaAntigenTestConfiguration();
    await ensureFluidAspirationCytologyTestConfiguration();
    await ensureHbElectrophoresisTestConfiguration();
    await ensureFoetalHaemoglobinTestConfiguration();
    await ensureFoetalHaemoglobinByHplcTestConfiguration();
    await ensureFreeBetaHcgTestConfiguration();
    await ensureFreeCholesterolTestConfiguration();
    await ensureFreeEstradiolTestConfiguration();
    await ensureFreePsaTestConfiguration();
    await ensureFreeTestosteroneTestConfiguration();
    await ensureGad65AntibodyTestConfiguration();
    await ensureGh90MinutesAfterGlucoseTestConfiguration();
    await ensureGhFastingGlucoseTestConfiguration();
    await ensureGrowthHormoneTestConfiguration();
    await ensureGlucoseToleranceTestConfiguration();
    await ensureGastrinLevelTestConfiguration();
    await ensureRandomGlucoseTestConfiguration();
    await ensureFungusCultureTestConfiguration();
    await ensureFungusCultureSensitivityTestConfiguration();
    await ensurePrealbuminTestConfiguration();
    await ensureHaptoglobinTestConfiguration();
    await ensureGramStainBacterialVaginosisTestConfiguration();
    await ensureAldolaseTestConfiguration();
    await ensureUrineProteinCreatinineRatioTestConfiguration();
    await ensureAlbuminCreatinineRatioTestConfiguration();
    await ensurePostPrandialBloodSugarTestConfiguration();
    await ensureTacrolimusTestConfiguration();
    await ensurePhosphorusTestConfiguration();
    await ensureUrineInorganicPhosphorusTestConfiguration();
    await ensureFreeInsulinTestConfiguration();
    await ensureMidnightInsulinTestConfiguration();
    await ensureJointFluidAfbStainTestConfiguration();
    await ensureSynovialFluidCalciumConfiguration();
    await ensureSynovialFluidCrystalConfiguration();
    await ensureSynovialFluidUricAcidConfiguration();
    await ensureT3UltraSensitiveTshConfiguration();
    await ensureT4UltraSensitiveTshConfiguration();
    await ensureTbIgaConfiguration();
    await ensureTbIgmConfiguration();
    await ensureThyroxineBindingGlobulinConfiguration();
    await ensureTotalDifferentialCountConfiguration();
    await ensureTotalDifferentialCountEsrConfiguration();
    await ensureTotalDifferentialCountMalariaParasiteConfiguration();
    await ensureTaeniaEchinococcusConfiguration();
    await ensureTesticularCancerMonitorProfileConfiguration();
    await ensureTesticularFunctionProfileConfiguration();
    await ensureThalassemiaProfileConfiguration();
    await ensureThroatSwabCultureConfiguration();
    await ensureThroatSwabCultureSensitivityConfiguration();
    await ensureAlkalinePhosphataseTestConfiguration();
    await ensureClotRetractionTestConfiguration();
    await ensureGroupBStrepTestConfiguration();
    await ensureFungusKohPreparationTestConfiguration();
    await ensureAlbertStainKlbTestConfiguration();
    await ensureBaccalSmearBrrBodyTestConfiguration();
    await ensureAutoimmuneProfileTestConfiguration();
    await ensureSputumAfbTestConfiguration();
    await ensureAfbReportSpecimenEntryConfiguration();
    await ensureStoolCultureTestConfiguration();
    await ensureUrineCultureTestConfiguration();
    await ensureUrineReCultureSensitivityTestConfiguration();
    await ensureMalariaParasiteIdentificationTestConfiguration();
    await ensureMycobacteriumCombinedPanelTestConfiguration();
    await ensureOvaAndParasiteTestConfiguration();
    await ensureTripleMarkerTestConfiguration();
    await ensureDoubleMarkerTestConfiguration();
    await ensurePax8TestConfiguration();
    await ensureGalectin3TestConfiguration();
    await ensureHer2TestConfiguration();
    await ensureDcpTestConfiguration();
    await ensureAfpTumorMarkerTestConfiguration();
    await ensureCa199TestConfiguration();
    await ensureCa153TestConfiguration();
    await ensureCa125TestConfiguration();
    await ensureTroponinITestConfiguration();
    await ensureTroponinTTestConfiguration();
    await ensureDengueNs1TestConfiguration();
    await ensureDengueIggTestConfiguration();
    await ensureDengueIgmTestConfiguration();
    await ensureRastTestConfiguration();
    await ensureWidalTestConfiguration();
    await ensureCrpTestConfiguration();
    await ensureTyphidotTestConfiguration();
    await ensureVdrlTestConfiguration();
    await ensureHavIggTestConfiguration();
    await ensureHavIgmTestConfiguration();
    await ensureHavTotalTestConfiguration();
    await ensureHbdhTestConfiguration();
    await ensureHcvTotalAntibodyTestConfiguration();
    await ensureHbDlcEsrTestConfiguration();
    await ensureHdvAntibodyTestConfiguration();
    await ensureHevTotalAntibodyTestConfiguration();
    await ensureHevAntibodyIggTestConfiguration();
    await ensureHevAntibodyIgmTestConfiguration();
    await ensureHivIAndIiTestConfiguration();
    await ensureHlaB27TestConfiguration();
    await ensureHangingDropPreparationTestConfiguration();
    await ensureHcvRapidScreeningTestConfiguration();
    await ensureHepatitisCRnaPcrQuantitativeTestConfiguration();
    await ensureHcvAntibodyIggTestConfiguration();
    await ensureHcvAntibodyIgmTestConfiguration();
    await ensureHbsAgTestConfiguration();
    await ensureHbsAgQuantitativeTestConfiguration();
    await ensureHepatitisBViralDnaQualitativeTestConfiguration();
    await ensureHepatitisBVirusTreatmentFollowUpTestConfiguration();
    await ensureHepatitisProfileTestConfiguration();
    await ensureHsv2IggTestConfiguration();
    await ensureHsv2IgmTestConfiguration();
    await ensureHsv1IggTestConfiguration();
    await ensureHsv1IgmTestConfiguration();
    await ensureImmaturePlateletFractionTestConfiguration();
    await ensureHistologyBiopsyPerSectionTestConfiguration();
    await ensureHomocystineBloodTestConfiguration();
    await ensureHomocystineUrineTestConfiguration();
    await ensureHypertensionProfileTestConfiguration();
    await ensureAntiHbcIgmTestConfiguration();
    await ensureHepatitisBProfileTestConfiguration();
    await ensureMantouxTestConfiguration();
    await ensureHiv12ScreeningTestConfiguration();
    await ensureAntiCcpTestConfiguration();
    await ensureImmunoglobulinIggTestConfiguration();
    await ensureImmunoglobulinIgeTestConfiguration();
    await ensureTotalIgeTestConfiguration();
    await ensureImmunoglobulinIgmTestConfiguration();
    await ensureImmunoglobulinIgaTestConfiguration();
    await ensureImmunoglobulinGAMPanelTestConfiguration();
    await ensureImmunoglobulinProfileTestConfiguration();
    await ensureIndiaInkPreparationTestConfiguration();
    await ensureAntiBTitreTestConfiguration();
    await ensureAntiATitreTestConfiguration();
    await ensureDustAllergyTestConfiguration();
    await ensureDengueFeverPanelTestConfiguration();
    await ensureG6PdTestConfiguration();
    await ensureAntiHbsTestConfiguration();
    await ensureGangliosideGm1IggTestConfiguration();
    await ensureGangliosideGm1IgmTestConfiguration();
    await ensureGangliosideGd1aIggTestConfiguration();
    await ensureGangliosideGd1aIgmTestConfiguration();
    await ensureGangliosideGd1bIggTestConfiguration();
    await ensureGangliosideGq1bIggTestConfiguration();
    await ensureAntiHistoneAntibodiesTestConfiguration();
    await ensureRibosomePAntibodiesTestConfiguration();
    await ensureVitaminETestConfiguration();
    await ensureVitaminB9TestConfiguration();
    await ensureVitaminKTestConfiguration();
    await ensureLdlCholesterolTestConfiguration();
    await ensureHdlCholesterolTestConfiguration();
    await ensureHdlLdlRatioTestConfiguration();
    await ensureIndirectBilirubinTestConfiguration();
    await ensureCalciumTestConfiguration();
    await ensureFerritinTestConfiguration();
    await ensureCPeptideTestConfiguration();
    await ensureVldlCholesterolTestConfiguration();
    await ensureComprehensiveMetabolicPanelTestConfiguration();
    await ensureElectrolyteProfileTestConfiguration();
    await ensurePotassiumTestConfiguration();
    await ensureAstSgotTestConfiguration();
    await ensureGlobulinTestConfiguration();
    await ensureAlbuminTestConfiguration();
    await ensureBunTestConfiguration();
    await ensureSerumUreaTestConfiguration();
    await ensureCtScanBrainBillingService();
    await ensureUltrasoundCatalogueTests();
    await ensureSodiumTestConfiguration();
    await ensureIronTestConfiguration();
    await ensureLacticAcidTestConfiguration();
    await ensureMagnesiumTestConfiguration();
    await ensureLipaseTestConfiguration();
    await ensureAmylaseTestConfiguration();
    await ensureGgtTestConfiguration();
    await ensureGgtGammaGtTestConfiguration();
    await ensureChlorideTestConfiguration();
    await ensureCreatinineTestConfiguration();
    await ensureIonizedCalciumTestConfiguration();
    await ensureFlecainideTestConfiguration();
    await ensurePhenobarbitalTestConfiguration();
    await ensureKetoneBodyTestConfiguration();
    await ensureUricAcidTestConfiguration();
    await ensureTibcTestConfiguration();
    await ensureSerumOsmolalityTestConfiguration();
    await ensureCreatinine24HourUrineTestConfiguration();
    await ensureArterialBloodGasTestConfiguration();
    await ensureManganeseBloodTestConfiguration();
    await ensureSeleniumSerumTestConfiguration();
    await seedCbcReportTests();
    await applyOneTimeMigration("cbc-calculation-defaults-v2", upgradeCbcCalculationDefaults);
    await applyOneTimeMigration("cbc-catalog-normalization-v3", normalizeCbcCatalogParameters);
    await ensureAbsoluteNeutrophilCountTestConfiguration();
    await ensureAbsoluteCountTestConfigurations();
    await ensureEsrTestConfiguration();
    await ensureIndividualHematologyReportTestConfigurations();
    await ensureHbTlcDlcEsrProfileBundle();
    await ensureBloodGroupTestConfiguration();
    await ensureDDimerTestConfiguration();
    await ensureSickleCellMutationAnalysisTestConfiguration();
    await ensureClottingTimeTestConfiguration();
    await ensureBleedingTimeTestConfiguration();
    await ensureCoagulationProfileTestConfiguration();
    await ensureFactorVTestConfiguration();
    await ensureFactorViiTestConfiguration();
    await ensureFactorIxTestConfiguration();
    await ensureFactorXTestConfiguration();
    await ensureFactorXiTestConfiguration();
    await ensureFactorViiiTestConfiguration();
    await ensureFactorXiiAndXiiiTestConfigurations();
    await ensurePeripheralBloodSmearTestConfiguration();
    await configureDefaultCalculatedParameters();
    await applyOneTimeMigration("legacy-report-schema-repair-v1", repairImportedLegacyReportSchemas);
    await applyOneTimeMigration("explicit-combination-report-content-v1", () => repairKnownCombinationSchemas({ all, get, run, transaction }));
    await applyOneTimeMigration("cell-report-schemas-v1", () => repairCellReportSchemas({ all, get, run, transaction }));
    await applyOneTimeMigration("blank-test-code-normalization-v1", normalizeBlankTestCodes);
    await applyOneTimeMigration("catalogue-display-name-normalization-v1", normalizeImportedCatalogueDisplayNames);
    await applyOneTimeMigration("catalogue-display-name-normalization-v2", normalizeImportedCatalogueDisplayNames);
    await applyOneTimeMigration("catalogue-abbreviation-first-v1", normalizeAbbreviationFirstCatalogueNames);
    await applyOneTimeMigration("catalogue-abbreviation-first-v2", normalizeAbbreviationFirstCatalogueNames);
    await applyOneTimeMigration("catalogue-abbreviation-first-v3", normalizeAbbreviationFirstCatalogueNames);
    await applyOneTimeMigration("repair-misrouted-pathology-tests-v1", repairMisroutedPendingPathologyTests);
    await retireDuplicateCatalogueTests();
    await ensureUserDefaults();
    await applyOneTimeMigration("blood-result-entry-permission-v1", grantLegacyBloodResultEntryPermission);
    await catalogueProtection.restore();
    await applyOneTimeMigration('urine-culture-entry-fields-v1', addUrineCultureEntryFields);
    await addUrineRoutineOptionalFields();
  } catch (error) {
    // Restore before surfacing a startup failure. If restoration itself cannot
    // run, retain the durable snapshot for recovery on the next startup.
    await catalogueProtection.restore();
    if (error.code !== "SQLITE_IOERR") {
      throw error;
    }

    await recoverCorruptDatabase();
    await createTables();
    await seedAdmin();
    await seedDoctors();
    await seedTests();
    await seedAssociates();
    await seedPathologyReportCatalog();
    await ensureReferencedReportTestConfigurations();
    await ensureAdditionalClinicalPathologyReportTestConfigurations();
    await ensureRtPcrTestConfiguration();
    await ensureTpmtGenotypingTestConfiguration();
    await ensureCysticFibrosisNewbornScreenTestConfiguration();
    await ensureKftTestConfiguration();
    await ensureFactorIiTestConfiguration();
    await ensureKaryotypeTestConfiguration();
    await ensureKaryotypingChromosomalAnalysisConfiguration();
    await ensureKaryotypingWithCBandingConfiguration();
    await ensureLipidProfileTestConfiguration();
    await ensureTotalLipidTestConfiguration();
    await ensureTotalProteinTestConfiguration();
    await ensureLipidComprehensiveProfileTestConfiguration();
    await ensureLipoproteinTestConfiguration();
    await ensureLipoproteinProfileTestConfiguration();
    await ensureLithiumTestConfiguration();
    await ensureLftTestConfiguration();
    await ensureAgRatioTestConfiguration();
    await ensureAnfQualitativeTestConfiguration();
    await ensureProstaticAcidPhosphataseTestConfiguration();
    await ensureTotalAcidPhosphataseTestConfiguration();
    await ensureAldehydeTestConfiguration();
    await ensureAldosteroneTestConfiguration();
    await ensureBloodAllergyTestConfiguration();
    await ensureDrugAllergyTestConfiguration();
    await ensureRandomUrineAlphaAmylaseTestConfiguration();
    await ensureTimedUrineAmylaseTestConfiguration();
    await ensureAmmoniaTestConfiguration();
    await ensureAndrogenPanelTestConfiguration();
    await ensureAndrostenedioneTestConfiguration();
    await ensureComprehensiveAnemiaProfileTestConfiguration();
    await ensureAnemiaScreeningProfileTestConfiguration();
    await ensureAntenatalProfileTestConfiguration();
    await ensureAntiTpoTestConfiguration();
    await ensureAntiTgTestConfiguration();
    await ensureAntiInsulinAntibodyTestConfiguration();
    await ensureAntiLeptospiraAntibodyTestConfiguration();
    await ensureAntiMicrosomalAntibodyTestConfiguration();
    await ensureAntiDsDnaAntibodyTestConfiguration();
    await ensureAntiSsDnaAntibodyTestConfiguration();
    await ensureAntiHistoneAntibodyTestConfiguration();
    await ensureAntiRibosomalPAntibodyTestConfiguration();
    await ensureAntiCcpAbTestConfiguration();
    await ensureAntiSpermAntibodyTestConfiguration();
    await ensureApolipoproteinA1TestConfiguration();
    await ensureUrineArsenicTestConfiguration();
    await ensureArthritisProfileTestConfiguration();
    await ensureAsciticFluidGramStainTestConfiguration();
    await ensureAsciticFluidTotalProteinTestConfiguration();
    await ensureBactecAerobicCultureTestConfiguration();
    await ensureBactecAnaerobicCultureTestConfiguration();
    await ensureBronchialPapCytologyTestConfigurations();
    await ensureCervicalPapSmearTestConfiguration();
    await ensureUlcerSmearPapTestConfiguration();
    await ensureUrineAcetoneTestConfiguration();
    await ensure24HourUrineUreaTestConfiguration();
    await ensure24HourUrineUricAcidTestConfiguration();
    await ensureUrinary17KetosteroidTestConfiguration();
    await ensureUrinaryVmaTestConfiguration();
    await ensureUrineObtThreeDayTestConfiguration();
    await ensureUrinePorphobilinogenTestConfiguration();
    await ensureUrinePregnancyTestConfiguration();
    await ensureUrineProteinAlbuminTestConfiguration();
    await ensure24HourUrineProteinTestConfiguration();
    await ensureUrineRoutineTestConfiguration();
    await ensureUrineReducingSubstancesTestConfiguration();
    await ensureUrineSugarTestConfiguration();
    await ensureUrineUrobilinogenTestConfiguration();
    await ensureUrinePhTestConfiguration();
    await ensureUroflowmetryTestConfiguration();
    await ensureVaginalCervicalSwabTestConfiguration();
    await ensureVaginalSwabAfbStainTestConfiguration();
    await ensureVaginalSwabGramStainTestConfiguration();
    await ensureValproateLevelTestConfiguration();
    await ensureVanDenBerghReactionTestConfiguration();
    await ensureWeilFelixTestConfiguration();
    await ensureWellWomenProfileTestConfiguration();
    await ensureWoundSwabAfbStainTestConfiguration();
    await ensureWoundSwabGramStainTestConfiguration();
    await ensure17HydroxyprogesteroneTestConfiguration();
    await ensureRandomUrineUricAcidTestConfiguration();
    await ensureUrethralDischargeCultureSensitivityTestConfiguration();
    await ensureCervicalSwabGramStainTestConfiguration();
    await ensureCervicalSwabAfbStainTestConfiguration();
    await ensureChikungunyaIggTestConfiguration();
    await ensureChikungunyaIgmTestConfiguration();
    await ensureChlamydiaAntibodyIggIgmTestConfiguration();
    await ensureChlamydiaAntigenTestConfiguration();
    await ensureRandomUrineChlorideTestConfiguration();
    await ensureSerumChlorideTestConfiguration();
    await ensure24HourUrineChlorideTestConfiguration();
    await ensureTotalCholesterolTestConfiguration();
    await ensureAnticardiolipinIgaTestConfiguration();
    await ensureAnticardiolipinIgaIggPanelTestConfiguration();
    await ensureAnticardiolipinIgaIgmPanelTestConfiguration();
    await ensureAnticardiolipinIggIgmPanelTestConfiguration();
    await ensureAnticardiolipinIggTestConfiguration();
    await ensureAnticardiolipinIgmTestConfiguration();
    await ensureApolipoproteinBTestConfiguration();
    await ensureAsciticFluidAnalysisTestConfiguration();
    await ensureSerumBicarbonateTestConfiguration();
    await ensureBilirubinFractionationTestConfiguration();
    await ensureMediumSectionBiopsyTestConfiguration();
    await ensureSmallSectionBiopsyTestConfiguration();
    await ensureBloodCultureSensitivityTestConfiguration();
    await ensureBodyFluidCultureSensitivityTestConfiguration();
    await ensureBodyFluidTotalProteinTestConfiguration();
    await ensureJointFluidProteinTestConfiguration();
    await ensureBodyFluidChlorideTestConfiguration();
    await ensureJointFluidChlorideTestConfiguration();
    await ensureCsfFluidChlorideTestConfiguration();
    await ensureCsfFluidProteinTestConfiguration();
    await ensureCsfFluidSpecificGravityTestConfiguration();
    await ensureCsfFluidGlucoseTestConfiguration();
    await ensureJointFluidSugarTestConfiguration();
      await ensureKahnTestConfiguration();
      await ensureKalaAzarRapidTestConfiguration();
      await ensureLeishmaniaKalaAzarAntibodyIggTestConfiguration();
      await ensureLeishmaniaKalaAzarAntibodyIgmTestConfiguration();
      await ensureLeptospiraAntibodiesIggIgmTestConfiguration();
      await ensureLeptospiraAntibodyIggTestConfiguration();
      await ensureLeptospiraAntibodyIgmTestConfiguration();
    await ensureUrineCalcium24HourTestConfiguration();
    await ensureCapillaryFragilityTestConfiguration();
    await ensureCardiacProfileTestConfiguration();
    await ensureColorectalCancerMonitorProfileTestConfiguration();
    await ensureLiverBiopsyTestConfiguration();
    await ensureLiverCancerMonitorProfileTestConfiguration();
    await ensureLupusAnticoagulantTestConfiguration();
    await ensureMdmaScreenTestConfiguration();
    await ensureUrineMagnesiumTestConfiguration();
    await ensureMalariaPanPfAntigenTestConfiguration();
    await ensureMalariaProfileTestConfiguration();
    await ensureMaleInfertilityProfileTestConfiguration();
    await ensureManganeseTestConfiguration();
    await ensureMeaslesRubeolaIggTestConfiguration();
    await ensureMeaslesRubeolaIgmTestConfiguration();
    await ensureMenstrualBloodTbPcrTestConfiguration();
    await ensureMicrofilariaTestConfiguration();
    await ensureMicroalbuminUrineTestConfiguration();
    await ensureNasalSwabGramStainTestConfiguration();
    await ensureOncologyProfileTestConfiguration();
    await ensureOptimalItAntigenTestConfiguration();
    await ensureOsmoticFragilityTestConfiguration();
    await ensureOvarianFunctionProfileTestConfiguration();
    await ensureAdditionalProfileReportConfigurations();
    await ensurePusAfbStainTestConfiguration();
    await ensurePusCultureSensitivityTestConfiguration();
    await ensureAnySiteSwabCultureSensitivityConfiguration();
    await ensurePusGramStainTestConfiguration();
    await ensurePeritonealFluidChlorideTestConfiguration();
    await ensurePeritonealFluidGramStainTestConfiguration();
    await ensurePeritonealFluidLdhTestConfiguration();
    await ensurePeritonealFluidProteinTestConfiguration();
    await ensurePeritonealFluidSugarTestConfiguration();
    await ensurePeritonealFluidSpecificGravityTestConfiguration();
    await ensurePertussisTestConfiguration();
    await ensurePhenytoinTestConfiguration();
    await ensurePhospholipidTestConfiguration();
    await ensurePhospholipidAntibodyIgGTestConfiguration();
    await ensurePhospholipidAntibodyIgMTestConfiguration();
    await ensureUrinePhosphorus24HourTestConfiguration();
    await ensureOxygenContentTestConfiguration();
    await ensurePleuralFluidSpecificGravityTestConfiguration();
    await ensurePleuralFluidProteinTestConfiguration();
    await ensurePleuralFluidSugarTestConfiguration();
    await ensurePostCoitalTestConfiguration();
    await ensureUrinePotassium24HourTestConfiguration();
    await ensureRandomUrinePotassiumTestConfiguration();
    await ensurePreEmploymentCheckUpConfiguration();
    await ensureOralPrecancerEarlyDetectionConfiguration();
    await ensurePregnancyElisaTestConfiguration();
    await ensureRbcWbcMorphologyConfiguration();
    await ensureRbcFragilityTestConfiguration();
    await ensureRectalSwabGramStainConfiguration();
    await ensureRenalKidneyProfileConfiguration();
    await ensureRespiratorySyncytialVirusConfiguration();
    await ensureHistologySlideReviewConfiguration();
    await ensureRheumaticFeverProfileConfiguration();
    await ensureRheumatoidProfileConfiguration();
    await ensureRubellaIggConfiguration();
    await ensureShbgConfiguration();
    await ensureSemenCultureConfiguration();
    await ensureSeminalFluidCultureSensitivityConfiguration();
    await ensureSputumCultureSensitivityConfiguration();
    await ensureSputumCultureNonAfbConfiguration();
    await ensureSputumGramStainConfiguration();
    await ensureSputumRespiratoryExaminationConfiguration();
    await ensureStoneAnalysisConfiguration();
    await ensureStoolObtConfiguration();
    await ensureStoolObtRoutineExaminationThreeDayConfiguration();
    await ensureStoolOpcConfiguration();
    await ensureStoolRoutineExaminationReducingSubstancesPhConfiguration();
    await ensureSeminalFluidGramStainConfiguration();
    await ensureSeminalGermCellStudyConfiguration();
    await ensureSerologyViralMarkerConfiguration();
    await ensureSexChromatinStudyConfiguration();
    await ensureSolubleLiverAntigenAntibodyConfiguration();
    await ensureSpirometryConfiguration();
    await ensureSemenFructoseConfiguration();
    await ensureSeminalFluidAfbStainConfiguration();
    await ensurePreOperativeProfileConfiguration();
    await ensurePreCathProfileConfiguration();
    await ensurePreMarriageProfileConfiguration();
    await ensureComplementFixationTestConfiguration();
    await ensureBilateralConjunctivalSwabTestConfiguration();
    await ensureRightConjunctivalSwabCultureTestConfiguration();
    await ensureConjunctivalSwabCultureTestConfiguration();
    await ensureCeruloplasminTestConfiguration();
    await ensureUrineCopper24HourTestConfiguration();
    await ensureRandomUrineCopperTestConfiguration();
    await ensureEveningCortisolTestConfiguration();
    await ensureMidnightCortisolTestConfiguration();
    await ensureMorningEveningCortisolTestConfiguration();
    await ensureMorningCortisolTestConfiguration();
    await ensureMorningEveningMidnightCortisolTestConfiguration();
    await ensureCryoglobulinsScreeningTestConfiguration();
    await ensureGndCultureTestConfiguration();
    await ensureGonorrheaTestConfiguration();
    await ensureUrethralDischargeGramStainTestConfiguration();
    await ensureGeneralGramStainTestConfiguration();
    await ensureGeneralHealthCheckUpTestConfiguration();
    await ensureCysticFibrosisGeneMutationTestConfiguration();
    await ensureCmvIggTestConfiguration();
    await ensureCsfFluidAfbStainTestConfiguration();
    await ensureThroatSwabAfbTestConfiguration();
    await ensureUrethralSwabAfbTestConfiguration();
    await ensureCsfFluidGramStainTestConfiguration();
    await ensureJointFluidGramStainTestConfiguration();
    await ensureBodyFluidBiochemistryTestConfiguration();
    await ensureBodyFluidSpecificGravityTestConfiguration();
    await ensureJointFluidSpecificGravityTestConfiguration();
    await ensureCpkWithCkMbTestConfiguration();
    await ensureCmvIgmIggTestConfiguration();
    await ensureComplementC3TestConfiguration();
    await ensureComplementC4TestConfiguration();
    await ensureCancaAntiPr3TestConfiguration();
    await ensureCreatinineClearanceTestConfiguration();
    await ensureCd3LymphocyteTestConfiguration();
    await ensureCd4LymphocyteTestConfiguration();
    await ensureBronchialWashingCultureSensitivityTestConfiguration();
    await ensureBoneMarrowAspirationCytologyTestConfiguration();
    await ensureBoneMarrowCytologyTestConfiguration();
    await ensureHba1cTestConfiguration();
    await ensureVitaminDTestConfiguration();
    await ensureVitaminCTestConfiguration();
    await ensureVitaminB12TestConfiguration();
    await ensureRandomBloodSugarTestConfiguration();
    await ensureFastingBloodSugarTestConfiguration();
    await ensureFastingPostPrandialBloodSugarTestConfiguration();
    await ensurePairedBiochemistryTests();
    await ensureBTypeNatriureticPeptideTestConfiguration();
    await ensureDigoxinTestConfiguration();
    await ensureCreatineKinaseTestConfiguration();
    await ensureBeta2MicroglobulinTestConfiguration();
    await ensureAltSgptTestConfiguration();
    await ensureDnphTestConfiguration();
    await ensureDiabeticProfileTestConfiguration();
    await ensureExtendedDiabeticProfileTestConfiguration();
    await ensureDiabeticRenalProfileTestConfiguration();
    await ensureEarSwabGramStainTestConfiguration();
    await ensureThroatSwabGramStainTestConfiguration();
    await ensureEarSwabAfbStainTestConfiguration();
    await ensureFshPrlTestConfiguration();
    await ensureFshLhPrlTestConfiguration();
    await ensureLhFshTestConfiguration();
    await ensureLhPrlTestConfiguration();
    await ensureLeadLevelTestConfiguration();
    await ensureFactorIiMutationTestConfiguration();
    await ensureFactorViiiImmunodepletedTestConfiguration();
    await ensureFemaleInfertilityProfileTestConfiguration();
    await ensureFernTestConfiguration();
    await ensureWuchereriaBancroftiAntigenTestConfiguration();
    await ensureFilariaAntigenTestConfiguration();
    await ensureFluidAspirationCytologyTestConfiguration();
    await ensureHbElectrophoresisTestConfiguration();
    await ensureFoetalHaemoglobinTestConfiguration();
    await ensureFoetalHaemoglobinByHplcTestConfiguration();
    await ensureFreeBetaHcgTestConfiguration();
    await ensureFreeCholesterolTestConfiguration();
    await ensureFreeEstradiolTestConfiguration();
    await ensureFreePsaTestConfiguration();
    await ensureFreeTestosteroneTestConfiguration();
    await ensureGad65AntibodyTestConfiguration();
    await ensureGh90MinutesAfterGlucoseTestConfiguration();
    await ensureGhFastingGlucoseTestConfiguration();
    await ensureGrowthHormoneTestConfiguration();
    await ensureGlucoseToleranceTestConfiguration();
    await ensureGastrinLevelTestConfiguration();
    await ensureRandomGlucoseTestConfiguration();
    await ensureFungusCultureTestConfiguration();
    await ensureFungusCultureSensitivityTestConfiguration();
    await ensurePrealbuminTestConfiguration();
    await ensureHaptoglobinTestConfiguration();
    await ensureGramStainBacterialVaginosisTestConfiguration();
    await ensureAldolaseTestConfiguration();
    await ensureUrineProteinCreatinineRatioTestConfiguration();
    await ensureAlbuminCreatinineRatioTestConfiguration();
    await ensurePostPrandialBloodSugarTestConfiguration();
    await ensureTacrolimusTestConfiguration();
    await ensurePhosphorusTestConfiguration();
    await ensureUrineInorganicPhosphorusTestConfiguration();
    await ensureFreeInsulinTestConfiguration();
    await ensureMidnightInsulinTestConfiguration();
    await ensureJointFluidAfbStainTestConfiguration();
    await ensureSynovialFluidCalciumConfiguration();
    await ensureSynovialFluidCrystalConfiguration();
    await ensureSynovialFluidUricAcidConfiguration();
    await ensureT3UltraSensitiveTshConfiguration();
    await ensureT4UltraSensitiveTshConfiguration();
    await ensureTbIgaConfiguration();
    await ensureTbIgmConfiguration();
    await ensureThyroxineBindingGlobulinConfiguration();
    await ensureTotalDifferentialCountConfiguration();
    await ensureTotalDifferentialCountEsrConfiguration();
    await ensureTotalDifferentialCountMalariaParasiteConfiguration();
    await ensureTaeniaEchinococcusConfiguration();
    await ensureTesticularCancerMonitorProfileConfiguration();
    await ensureTesticularFunctionProfileConfiguration();
    await ensureThalassemiaProfileConfiguration();
    await ensureThroatSwabCultureConfiguration();
    await ensureThroatSwabCultureSensitivityConfiguration();
    await ensureAlkalinePhosphataseTestConfiguration();
    await ensureClotRetractionTestConfiguration();
    await ensureGroupBStrepTestConfiguration();
    await ensureFungusKohPreparationTestConfiguration();
    await ensureAlbertStainKlbTestConfiguration();
    await ensureBaccalSmearBrrBodyTestConfiguration();
    await ensureAutoimmuneProfileTestConfiguration();
    await ensureSputumAfbTestConfiguration();
    await ensureAfbReportSpecimenEntryConfiguration();
    await ensureStoolCultureTestConfiguration();
    await ensureUrineCultureTestConfiguration();
    await ensureUrineReCultureSensitivityTestConfiguration();
    await ensureMalariaParasiteIdentificationTestConfiguration();
    await ensureMycobacteriumCombinedPanelTestConfiguration();
    await ensureOvaAndParasiteTestConfiguration();
    await ensureTripleMarkerTestConfiguration();
    await ensureDoubleMarkerTestConfiguration();
    await ensurePax8TestConfiguration();
    await ensureGalectin3TestConfiguration();
    await ensureHer2TestConfiguration();
    await ensureDcpTestConfiguration();
    await ensureAfpTumorMarkerTestConfiguration();
    await ensureCa199TestConfiguration();
    await ensureCa153TestConfiguration();
    await ensureCa125TestConfiguration();
    await ensureTroponinITestConfiguration();
    await ensureTroponinTTestConfiguration();
    await ensureDengueNs1TestConfiguration();
    await ensureDengueIggTestConfiguration();
    await ensureDengueIgmTestConfiguration();
    await ensureRastTestConfiguration();
    await ensureWidalTestConfiguration();
      await ensureCrpTestConfiguration();
      await ensureTyphidotTestConfiguration();
      await ensureVdrlTestConfiguration();
      await ensureHavIggTestConfiguration();
      await ensureHavIgmTestConfiguration();
      await ensureHavTotalTestConfiguration();
      await ensureHbdhTestConfiguration();
      await ensureHcvTotalAntibodyTestConfiguration();
      await ensureHbDlcEsrTestConfiguration();
      await ensureHdvAntibodyTestConfiguration();
      await ensureHevTotalAntibodyTestConfiguration();
      await ensureHevAntibodyIggTestConfiguration();
      await ensureHevAntibodyIgmTestConfiguration();
      await ensureHivIAndIiTestConfiguration();
      await ensureHlaB27TestConfiguration();
      await ensureHangingDropPreparationTestConfiguration();
      await ensureHcvRapidScreeningTestConfiguration();
      await ensureHepatitisCRnaPcrQuantitativeTestConfiguration();
      await ensureHcvAntibodyIggTestConfiguration();
      await ensureHcvAntibodyIgmTestConfiguration();
      await ensureHbsAgTestConfiguration();
      await ensureHbsAgQuantitativeTestConfiguration();
      await ensureHepatitisBViralDnaQualitativeTestConfiguration();
      await ensureHepatitisBVirusTreatmentFollowUpTestConfiguration();
      await ensureHepatitisProfileTestConfiguration();
      await ensureHsv2IggTestConfiguration();
      await ensureHsv2IgmTestConfiguration();
      await ensureHsv1IggTestConfiguration();
      await ensureHsv1IgmTestConfiguration();
      await ensureImmaturePlateletFractionTestConfiguration();
      await ensureHistologyBiopsyPerSectionTestConfiguration();
      await ensureHomocystineBloodTestConfiguration();
      await ensureHomocystineUrineTestConfiguration();
      await ensureHypertensionProfileTestConfiguration();
      await ensureAntiHbcIgmTestConfiguration();
      await ensureHepatitisBProfileTestConfiguration();
      await ensureMantouxTestConfiguration();
      await ensureHiv12ScreeningTestConfiguration();
      await ensureAntiCcpTestConfiguration();
      await ensureImmunoglobulinIggTestConfiguration();
      await ensureImmunoglobulinIgeTestConfiguration();
      await ensureTotalIgeTestConfiguration();
      await ensureImmunoglobulinIgmTestConfiguration();
      await ensureImmunoglobulinIgaTestConfiguration();
      await ensureImmunoglobulinGAMPanelTestConfiguration();
      await ensureImmunoglobulinProfileTestConfiguration();
      await ensureIndiaInkPreparationTestConfiguration();
      await ensureAntiBTitreTestConfiguration();
      await ensureAntiATitreTestConfiguration();
      await ensureDustAllergyTestConfiguration();
      await ensureDengueFeverPanelTestConfiguration();
      await ensureG6PdTestConfiguration();
      await ensureAntiHbsTestConfiguration();
      await ensureGangliosideGm1IggTestConfiguration();
      await ensureGangliosideGm1IgmTestConfiguration();
      await ensureGangliosideGd1aIggTestConfiguration();
      await ensureGangliosideGd1aIgmTestConfiguration();
      await ensureGangliosideGd1bIggTestConfiguration();
      await ensureGangliosideGq1bIggTestConfiguration();
      await ensureAntiHistoneAntibodiesTestConfiguration();
      await ensureRibosomePAntibodiesTestConfiguration();
    await ensureVitaminETestConfiguration();
    await ensureVitaminB9TestConfiguration();
    await ensureVitaminKTestConfiguration();
    await ensureLdlCholesterolTestConfiguration();
    await ensureHdlCholesterolTestConfiguration();
    await ensureHdlLdlRatioTestConfiguration();
    await ensureIndirectBilirubinTestConfiguration();
    await ensureCalciumTestConfiguration();
    await ensureFerritinTestConfiguration();
    await ensureCPeptideTestConfiguration();
    await ensureVldlCholesterolTestConfiguration();
    await ensureComprehensiveMetabolicPanelTestConfiguration();
    await ensureElectrolyteProfileTestConfiguration();
    await ensurePotassiumTestConfiguration();
    await ensureAstSgotTestConfiguration();
    await ensureGlobulinTestConfiguration();
    await ensureAlbuminTestConfiguration();
    await ensureBunTestConfiguration();
    await ensureSerumUreaTestConfiguration();
    await ensureCtScanBrainBillingService();
    await ensureUltrasoundCatalogueTests();
    await ensureSodiumTestConfiguration();
    await ensureIronTestConfiguration();
    await ensureLacticAcidTestConfiguration();
    await ensureMagnesiumTestConfiguration();
    await ensureLipaseTestConfiguration();
    await ensureAmylaseTestConfiguration();
    await ensureGgtTestConfiguration();
    await ensureGgtGammaGtTestConfiguration();
    await ensureChlorideTestConfiguration();
    await ensureCreatinineTestConfiguration();
    await ensureIonizedCalciumTestConfiguration();
    await ensureFlecainideTestConfiguration();
    await ensurePhenobarbitalTestConfiguration();
    await ensureKetoneBodyTestConfiguration();
    await ensureUricAcidTestConfiguration();
    await ensureTibcTestConfiguration();
    await ensureSerumOsmolalityTestConfiguration();
    await ensureCreatinine24HourUrineTestConfiguration();
    await ensureArterialBloodGasTestConfiguration();
    await ensureManganeseBloodTestConfiguration();
    await ensureSeleniumSerumTestConfiguration();
    await seedCbcReportTests();
    await applyOneTimeMigration("cbc-calculation-defaults-v2", upgradeCbcCalculationDefaults);
    await applyOneTimeMigration("cbc-catalog-normalization-v3", normalizeCbcCatalogParameters);
    await ensureAbsoluteNeutrophilCountTestConfiguration();
    await ensureAbsoluteCountTestConfigurations();
    await ensureEsrTestConfiguration();
    await ensureIndividualHematologyReportTestConfigurations();
    await ensureHbTlcDlcEsrProfileBundle();
    await ensureBloodGroupTestConfiguration();
    await ensureDDimerTestConfiguration();
    await ensureSickleCellMutationAnalysisTestConfiguration();
    await ensureClottingTimeTestConfiguration();
    await ensureBleedingTimeTestConfiguration();
    await ensureCoagulationProfileTestConfiguration();
    await ensureFactorVTestConfiguration();
    await ensureFactorViiTestConfiguration();
    await ensureFactorIxTestConfiguration();
    await ensureFactorXTestConfiguration();
    await ensureFactorXiTestConfiguration();
    await ensureFactorViiiTestConfiguration();
    await ensureFactorXiiAndXiiiTestConfigurations();
    await ensurePeripheralBloodSmearTestConfiguration();
    await configureDefaultCalculatedParameters();
    await applyOneTimeMigration("legacy-report-schema-repair-v1", repairImportedLegacyReportSchemas);
    await applyOneTimeMigration("explicit-combination-report-content-v1", () => repairKnownCombinationSchemas({ all, get, run, transaction }));
    await applyOneTimeMigration("cell-report-schemas-v1", () => repairCellReportSchemas({ all, get, run, transaction }));
    await applyOneTimeMigration("blank-test-code-normalization-v1", normalizeBlankTestCodes);
    await applyOneTimeMigration("catalogue-display-name-normalization-v1", normalizeImportedCatalogueDisplayNames);
    await applyOneTimeMigration("catalogue-display-name-normalization-v2", normalizeImportedCatalogueDisplayNames);
    await applyOneTimeMigration("catalogue-abbreviation-first-v1", normalizeAbbreviationFirstCatalogueNames);
    await applyOneTimeMigration("catalogue-abbreviation-first-v2", normalizeAbbreviationFirstCatalogueNames);
    await applyOneTimeMigration("catalogue-abbreviation-first-v3", normalizeAbbreviationFirstCatalogueNames);
    await applyOneTimeMigration("repair-misrouted-pathology-tests-v1", repairMisroutedPendingPathologyTests);
    await retireDuplicateCatalogueTests();
    await ensureUserDefaults();
    await applyOneTimeMigration("bill-collection-permission-v1", grantLegacyDueCollectionPermission);
    await applyOneTimeMigration("blood-result-entry-permission-v1", grantLegacyBloodResultEntryPermission);
  }
  await applyOneTimeMigration('standard-cbc-esr-entry-v1', addStandardCbcEsrEntry);
  await applyOneTimeMigration('ecg-xray-catalogue-v1', addEcgAndXrayTests);
  await applyOneTimeMigration('daily-sputum-afb-v1', addDailySputumAfbTests);
  await applyOneTimeMigration('sputum-culture-tests-v1', addSputumCultureTests);
  await applyOneTimeMigration('semen-timed-motility-v1', () =>
    require('../services/semenAnalysis').upgrade({ all, run, transaction }));
  await applyOneTimeMigration('mantoux-single-format-v2', () =>
    require('../services/mantoux').upgrade({ all, run, transaction }));
  await applyOneTimeMigration('typhidot-optional-details-v2', () =>
    require('../services/typhidot').upgrade({ all, run, transaction }));
  await applyOneTimeMigration('urine-pregnancy-entry-v1', async () => {
    const { isUrinePregnancyTest } = require('../services/urinePregnancy');
    const tests = await all('SELECT name, code, sample_type FROM tests');
    if (tests.some(test => isUrinePregnancyTest(test) || /^upt$/i.test(test.code) || /^urine pregnancy test$/i.test(test.name))) return;
    await run(`INSERT INTO tests (name, code, category, sample_type, price, active, created_at)
      VALUES ('Urine Pregnancy Test', 'UPT', 'Serology', 'Urine', 0, 1, ?)`, [buildNow()]);
    await ensureUrinePregnancyTestConfiguration();
  });
  await applyOneTimeMigration('stool-pus-routine-v1', async () => {
    const { profiles, routineProfile } = require('../services/routineExaminations');
    const tests = await all('SELECT name, code FROM tests');
    for (const profile of profiles) {
      const { specimen, code } = profile;
      const name = specimen + ' RE (Routine Examination)';
      const names = tests.filter(test => routineProfile(test) === profile).map(test => test.name.toLowerCase());
      if (!names.length) {
        if (tests.some(test => String(test.code).toUpperCase() === code)) continue;
        await run(`INSERT INTO tests(name, code, sample_type, category, price, active, created_at)
          VALUES (?, ?, ?, 'Microbiology', 0, 1, ?)`, [name, code, specimen, buildNow()]);
        names.push(name.toLowerCase());
      }
      await ensureBlankReportFormatConfiguration({ all, get, run, transaction }, {
        names, schemaName: name, sampleType: specimen,
      });
    }
  });
  await applyOneTimeMigration('stool-re-chemical-reaction-v1', () =>
    require('../services/routineExaminations').upgradeStoolChemistry({ all, run, transaction }));
  await applyOneTimeMigration('pus-culture-test-v1', async () => {
    const cultures = require('../../frontend/scripts/urineCulture');
    const tests = await all('SELECT name, code FROM tests');
    if (tests.some(test => cultures.forTest(test)?.key === 'pus')) return;
    await transaction(async () => {
      await run(`INSERT INTO tests(name, code, category, sample_type, price, active, created_at)
        VALUES ('PUS Culture & Sensitivity', 'PUSCS', 'Microbiology', 'Pus', 0, 1, ?)`, [buildNow()]);
      await ensurePusCultureSensitivityTestConfiguration({ all, get, run, transaction: work => work() });
    });
  });
  await applyOneTimeMigration('semen-culture-test-v1', async () => {
    const cultures = require('../../frontend/scripts/urineCulture');
    const tests = await all('SELECT name, code FROM tests');
    if (tests.some(test => cultures.forTest(test)?.key === 'semen')) return;
    await transaction(async () => {
      await run(`INSERT INTO tests(name, code, category, sample_type, price, active, created_at)
        VALUES ('Semen Culture', 'SEMENCS', 'Microbiology', 'Semen', 0, 1, ?)`, [buildNow()]);
      await ensureSemenCultureConfiguration({ all, get, run, transaction: work => work() });
    });
  });
  // Existing labs restore their own catalogue after seeding. Upgrade only the ratio.
  await applyOneTimeMigration('lft-ast-alt-ratio-v1', async () => {
    for (const test of await findLftTests({ all })) await configureAstAltRatio({ all, run }, test.id);
  });
  await applyOneTimeMigration('lipid-profile-calculations-v1', enableLipidProfileCalculations);
  await applyOneTimeMigration('numeric-result-limits-v1', seedNumericBoldLimits);
  await applyOneTimeMigration('serum-na-k-cl-panel-v1', () => addSerumElectrolytePanel('NAKCL'));
  await applyOneTimeMigration('serum-na-k-panel-v1', () => addSerumElectrolytePanel('NAK'));
  await applyOneTimeMigration('standalone-triglycerides-v1', addStandaloneTriglycerides);
  await applyOneTimeMigration('bt-ct-panel-v1', addBtCtPanel);
  await applyOneTimeMigration('tc-dc-esr-panel-v1', () =>
    require('../services/tcDcEsr').upgrade({ all, get, run, transaction }));
  // Run after restoring lab settings. Explicit urine assays have their own catalogue entries.
  await applyOneTimeMigration('po4-serum-specimen-v1', async () => {
    const rows = await all("SELECT id, name, code FROM tests WHERE lower(trim(sample_type)) LIKE '%urine%'");
    for (const row of rows) {
      const name = row.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (/urin|24h|24hr/.test(name)) continue;
      if (String(row.code || '').trim().toUpperCase() === 'PO4' ||
          ['po4', 'po4inorganicphosphate', 'inorganicphosphatepo4', 'inorganicphosphate',
            'phosphorusserum', 'inorganicphosphorusserum'].includes(name)) {
        await run("UPDATE tests SET sample_type = 'Serum' WHERE id = ?", [row.id]);
      }
    }
  });
}

async function recoverCorruptDatabase() {
  const databasePath = getDatabasePath();
  const ext = path.extname(databasePath);
  const name = path.basename(databasePath, ext);
  const dir = path.dirname(databasePath);
  const timestamp = new Date().toISOString().replaceAll(":", "-");
  const recoveredPath = path.join(dir, `${name}.recovered-${timestamp}${ext}`);
  await switchDatabasePath(recoveredPath);
  await fs.writeFile(recoveredPath, "");
}

if (require.main === module) {
  initializeDatabase()
    .then(() => {
      console.log("Database initialization complete.");
      process.exit(0);
    })
    .catch((error) => {
      console.error("Database initialization failed:", error);
      process.exit(1);
    });
}

module.exports = { initializeDatabase, ensureUserDefaults, normalizeImportedCatalogueDisplayNames, normalizeAbbreviationFirstCatalogueNames, ensureDiabeticProfileTestConfiguration, ensureExtendedDiabeticProfileTestConfiguration, ensureDiabeticRenalProfileTestConfiguration, ensureEarSwabGramStainTestConfiguration, ensureEarSwabAfbStainTestConfiguration, ensureFshPrlTestConfiguration, ensureFshLhPrlTestConfiguration, ensureFactorIiMutationTestConfiguration, ensureFactorViiiImmunodepletedTestConfiguration, ensureFemaleInfertilityProfileTestConfiguration, ensureFernTestConfiguration, ensureWuchereriaBancroftiAntigenTestConfiguration, ensureFilariaAntigenTestConfiguration, ensureFoetalHaemoglobinTestConfiguration, ensureFoetalHaemoglobinByHplcTestConfiguration, ensureFreeBetaHcgTestConfiguration, ensureFreeCholesterolTestConfiguration, ensureFreeEstradiolTestConfiguration, ensureFreePsaTestConfiguration, ensureFreeTestosteroneTestConfiguration, ensureFungusCultureTestConfiguration, ensureFungusCultureSensitivityTestConfiguration, ensureAntiInsulinAntibodyTestConfiguration, ensureAntiLeptospiraAntibodyTestConfiguration, ensureAntiMicrosomalAntibodyTestConfiguration, ensureAntiDsDnaAntibodyTestConfiguration, ensureAntiSsDnaAntibodyTestConfiguration, ensureAntiHistoneAntibodyTestConfiguration, ensureAntiRibosomalPAntibodyTestConfiguration, ensureAntiCcpAbTestConfiguration, ensureAntiSpermAntibodyTestConfiguration, ensureApolipoproteinA1TestConfiguration, ensureUrineArsenicTestConfiguration, ensureArthritisProfileTestConfiguration, ensureAsciticFluidGramStainTestConfiguration, ensureAsciticFluidTotalProteinTestConfiguration, ensureBodyFluidBiochemistryTestConfiguration, ensureBodyFluidSpecificGravityTestConfiguration, ensureCsfFluidChlorideTestConfiguration, ensureCsfFluidProteinTestConfiguration, ensureCsfFluidSpecificGravityTestConfiguration, ensureCsfFluidGlucoseTestConfiguration, ensureUrineCalcium24HourTestConfiguration, ensureCapillaryFragilityTestConfiguration, ensureCardiacProfileTestConfiguration, ensureColorectalCancerMonitorProfileTestConfiguration, ensureComplementFixationTestConfiguration, ensureBilateralConjunctivalSwabTestConfiguration, ensureRightConjunctivalSwabCultureTestConfiguration, ensureConjunctivalSwabCultureTestConfiguration, ensureCeruloplasminTestConfiguration, ensureUrineCopper24HourTestConfiguration, ensureRandomUrineCopperTestConfiguration, ensureEveningCortisolTestConfiguration, ensureMidnightCortisolTestConfiguration, ensureMorningEveningCortisolTestConfiguration, ensureCryoglobulinsScreeningTestConfiguration, ensureGndCultureTestConfiguration, ensureCysticFibrosisGeneMutationTestConfiguration, ensureCmvIggTestConfiguration, ensureCervicalPapSmearTestConfiguration, ensureCervicalSwabGramStainTestConfiguration, ensureChikungunyaIggTestConfiguration, ensureChikungunyaIgmTestConfiguration, ensureChlamydiaAntibodyIggIgmTestConfiguration, ensureRandomUrineChlorideTestConfiguration, ensureSerumChlorideTestConfiguration, ensure24HourUrineChlorideTestConfiguration, ensureCsfFluidAfbStainTestConfiguration, ensureCsfFluidGramStainTestConfiguration, ensureCpkWithCkMbTestConfiguration, ensureCmvIgmIggTestConfiguration, ensureComplementC3TestConfiguration, ensureComplementC4TestConfiguration, ensureCancaAntiPr3TestConfiguration, ensureCreatinineClearanceTestConfiguration, ensureCd3LymphocyteTestConfiguration, ensureCd4LymphocyteTestConfiguration, ensureBronchialWashingCultureSensitivityTestConfiguration, ensureBactecAerobicCultureTestConfiguration, ensureBactecAnaerobicCultureTestConfiguration, ensureBronchialPapCytologyTestConfigurations, ensureLftTestConfiguration };
module.exports.ensureUrinary17KetosteroidTestConfiguration = ensureUrinary17KetosteroidTestConfiguration;
module.exports.ensureUrinaryVmaTestConfiguration = ensureUrinaryVmaTestConfiguration;
module.exports.ensureUrineObtThreeDayTestConfiguration = ensureUrineObtThreeDayTestConfiguration;
module.exports.ensureUrinePorphobilinogenTestConfiguration = ensureUrinePorphobilinogenTestConfiguration;
module.exports.ensureUrinePregnancyTestConfiguration = ensureUrinePregnancyTestConfiguration;
module.exports.ensureUrineProteinAlbuminTestConfiguration = ensureUrineProteinAlbuminTestConfiguration;
module.exports.ensure24HourUrineProteinTestConfiguration = ensure24HourUrineProteinTestConfiguration;
module.exports.ensureUrineRoutineTestConfiguration = ensureUrineRoutineTestConfiguration;
module.exports.ensureUrineReCultureSensitivityTestConfiguration = ensureUrineReCultureSensitivityTestConfiguration;
module.exports.ensureUrineReducingSubstancesTestConfiguration = ensureUrineReducingSubstancesTestConfiguration;
module.exports.ensureUrineSugarTestConfiguration = ensureUrineSugarTestConfiguration;
module.exports.ensureUrineUrobilinogenTestConfiguration = ensureUrineUrobilinogenTestConfiguration;
module.exports.ensureUrinePhTestConfiguration = ensureUrinePhTestConfiguration;
module.exports.ensureUroflowmetryTestConfiguration = ensureUroflowmetryTestConfiguration;
module.exports.ensureVaginalCervicalSwabTestConfiguration = ensureVaginalCervicalSwabTestConfiguration;
module.exports.ensureVaginalSwabAfbStainTestConfiguration = ensureVaginalSwabAfbStainTestConfiguration;
module.exports.ensureVaginalSwabGramStainTestConfiguration = ensureVaginalSwabGramStainTestConfiguration;
module.exports.ensureValproateLevelTestConfiguration = ensureValproateLevelTestConfiguration;
module.exports.ensureVanDenBerghReactionTestConfiguration = ensureVanDenBerghReactionTestConfiguration;
module.exports.ensureWeilFelixTestConfiguration = ensureWeilFelixTestConfiguration;
module.exports.ensureWellWomenProfileTestConfiguration = ensureWellWomenProfileTestConfiguration;
module.exports.ensureWoundSwabAfbStainTestConfiguration = ensureWoundSwabAfbStainTestConfiguration;
module.exports.ensureWoundSwabGramStainTestConfiguration = ensureWoundSwabGramStainTestConfiguration;
module.exports.ensure17HydroxyprogesteroneTestConfiguration = ensure17HydroxyprogesteroneTestConfiguration;
module.exports.ensureCtScanBrainBillingService = ensureCtScanBrainBillingService;
module.exports.ensureUltrasoundCatalogueTests = ensureUltrasoundCatalogueTests;
module.exports.ensureFastingPostPrandialBloodSugarTestConfiguration = ensureFastingPostPrandialBloodSugarTestConfiguration;
module.exports.ensurePairedBiochemistryTests = ensurePairedBiochemistryTests;
module.exports.ensureAfbReportSpecimenEntryConfiguration = ensureAfbReportSpecimenEntryConfiguration;
module.exports.grantLegacyBloodResultEntryPermission = grantLegacyBloodResultEntryPermission;
