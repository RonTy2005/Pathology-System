// Existing catalogue values belong to the lab. Keep a durable snapshot while
// startup migrations run, including across a crash or interrupted update.
function createCatalogueProtection({ get, run, transaction }) {
  async function hasSnapshot() {
    return Boolean(await get("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'lab_catalogue_guard_tests'"));
  }

  async function restore() {
    if (!await hasSnapshot()) return false;
    const hasBounds = Boolean(await get("SELECT 1 AS present FROM pragma_table_info('lab_catalogue_guard_parameters') WHERE name = 'bold_lower_limit'"));
    const targetHasBounds = Boolean(await get("SELECT 1 AS present FROM pragma_table_info('test_parameters') WHERE name = 'bold_lower_limit'"));
    await transaction(async () => {
      await run(`UPDATE tests SET
        price = (SELECT price FROM lab_catalogue_guard_tests WHERE id = tests.id),
        report_body = (SELECT report_body FROM lab_catalogue_guard_tests WHERE id = tests.id),
        default_report_body = (SELECT default_report_body FROM lab_catalogue_guard_tests WHERE id = tests.id),
        active = (SELECT active FROM lab_catalogue_guard_tests WHERE id = tests.id)
        WHERE id IN (SELECT id FROM lab_catalogue_guard_tests)`);
      await run('DELETE FROM test_parameters WHERE test_id IN (SELECT id FROM lab_catalogue_guard_tests)');
      await run(`INSERT INTO test_parameters (id, test_id, parameter_name, unit, normal_range,
        reference_value_customized, entry_mode, calculation_formula, calculation_precision, display_order${targetHasBounds ? ', bold_lower_limit, bold_upper_limit' : ''})
        SELECT id, test_id, parameter_name, unit, normal_range, reference_value_customized,
        entry_mode, calculation_formula, calculation_precision, display_order${targetHasBounds ? (hasBounds ? ', bold_lower_limit, bold_upper_limit' : ', NULL, NULL') : ''}
        FROM lab_catalogue_guard_parameters WHERE test_id IN (SELECT id FROM tests)`);
      await run('DROP TABLE lab_catalogue_guard_parameters');
      await run('DROP TABLE lab_catalogue_guard_tests');
    });
    return true;
  }

  async function begin() {
    await restore();
    const count = await get('SELECT COUNT(*) AS count FROM tests');
    if (!count?.count) return false;
    await transaction(async () => {
      await run('CREATE TABLE lab_catalogue_guard_tests AS SELECT id, price, report_body, default_report_body, active FROM tests');
      await run('CREATE TABLE lab_catalogue_guard_parameters AS SELECT * FROM test_parameters');
    });
    return true;
  }

  return { begin, restore };
}

module.exports = { createCatalogueProtection };
