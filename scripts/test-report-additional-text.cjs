const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const { buildReportHtml } = require('../src/utils/reportFormatter');
const { sampleReport } = require('./audit-report-content.cjs');
const { ROLES, PERMISSIONS } = require('../src/config/constants');

test('finalizing saves changed values, leaves unchanged forms alone, and stops on a save failure', async () => {
  const source = fs.readFileSync(require.resolve('../frontend/scripts/common.js'), 'utf8');
  const helper = source.slice(source.indexOf('async function savePendingResultAdditionalText('), source.indexOf('\nfunction renderResultParameterField('));
  const context = {
    resultFormSnapshot: form => JSON.stringify(form.value),
    reportAdditionsChanged: () => false,
    markResultFormKeyboardSaved: form => { form.dataset.keyboardSavedSnapshot = JSON.stringify(form.value); },
  };
  vm.runInNewContext(helper, context);
  function form(value, saved, visitId = '1') {
    return { value, dataset: { visitId, keyboardSavedSnapshot: JSON.stringify(saved) },
      querySelector: selector => selector.includes('button[type=') ? { disabled: false } : null,
      querySelectorAll: () => [] };
  }
  const changed = form('entered', ''), unchanged = form('', ''), otherVisit = form('other', '', '2');
  const container = { querySelectorAll: () => [changed, unchanged, otherVisit] };
  const saved = [];
  await context.savePendingResultAdditionalText(container, async item => saved.push(item.value), 1, true);
  assert.deepEqual(saved, ['entered']);
  assert.equal(changed.dataset.keyboardSavedSnapshot, JSON.stringify('entered'));
  changed.value = 'new value';
  await assert.rejects(context.savePendingResultAdditionalText(container, async () => { throw new Error('save failed'); }, 1, true), /save failed/);
  assert.equal(changed.dataset.keyboardSavedSnapshot, JSON.stringify('entered'));
  await assert.rejects(context.savePendingResultAdditionalText(container, async item => { item.value = 'changed during save'; }, 1, true), /changed while saving/);
});

test('bold additional text is rendered safely and old plain text stays unchanged', () => {
  const encoded = 'LABSHIELD-RICH-1:' + JSON.stringify([['Normal ', false], ['bold <script>', true], [' end', false]]);
  const html = buildReportHtml(sampleReport({ name:'Total Protein', parameters:[], additional_report_text:encoded }));
  assert.match(html, /Normal <strong>bold &lt;script&gt;<\/strong> end/);
  assert.doesNotMatch(html, /<strong>bold <script>/);
  const legacy = buildReportHtml(sampleReport({ name:'Total Protein', parameters:[], additional_report_text:'Plain text' }));
  assert.match(legacy, /<p>Plain text<\/p>/);
});

test('additional text appears below results, before template notes, escaped and only on its own test', () => {
  for (const entry of [
    { name: 'Total Protein', parameters: [{ parameter_name: 'Total Protein, Serum', value: '7.2' }] },
    { name: 'Custom Laboratory Test', report_body: 'Existing catalogue description', parameters: [{ parameter_name: 'Result', value: '12' }] },
    { name: 'FT4 & TSH', parameters: [{ parameter_name: 'FT4, Serum', value: '1.1' }, { parameter_name: 'TSH, Serum', value: '2' }] },
    { name: 'Liver Biopsy', parameters: [{ parameter_name: 'Diagnosis', value: 'Laboratory diagnosis' }] },
  ]) {
    const without = buildReportHtml(sampleReport(entry));
    const withText = buildReportHtml(sampleReport({ ...entry, additional_report_text: 'Doctor advice <script>alert(1)</script>\nRepeat as advised' }));
    const section = /<section class="additional-report-text" data-additional-report-text>[\s\S]*?<\/section>/;
    assert.match(withText, section);
    assert.match(withText, /Doctor advice &lt;script&gt;alert\(1\)&lt;\/script&gt;\nRepeat as advised/);
    assert.equal(withText.replace(section, ''), without, 'the existing report template remains identical');
    const advicePosition = withText.indexOf('<section class="additional-report-text"');
    if (entry.name !== 'Liver Biopsy') assert.ok(withText.lastIndexOf('</table>', advicePosition) >= 0);
    assert.ok(advicePosition < withText.indexOf('<div class="report-footer">'));
    if (entry.name === 'Total Protein') assert.ok(advicePosition < withText.indexOf('<div class="single-analyte-notes'));
    if (entry.report_body) assert.ok(advicePosition < withText.indexOf('Existing catalogue description'));
    if (entry.name === 'Liver Biopsy') assert.ok(advicePosition < withText.indexOf('<div class="report-template-notes liver-biopsy-notes'));
  }
  const first = { name: 'Total Protein', parameters: [], additional_report_text: 'Advice for protein only' };
  const second = { name: 'Urine Acetone', parameters: [], additional_report_text: 'Advice for urine only' };
  const html = buildReportHtml({ ...sampleReport(first), tests: [first, second] });
  assert.equal((html.match(/Advice for protein only/g) || []).length, 1);
  assert.equal((html.match(/Advice for urine only/g) || []).length, 1);
  assert.ok(html.indexOf('Advice for protein only') < html.indexOf('URINE ACETONE'));
  const blank = buildReportHtml(sampleReport({ ...first, additional_report_text: '  \n ' }));
  assert.doesNotMatch(blank, /<section class="additional-report-text"/);
});

test('additional test entries join the existing results table without a second titled table', () => {
  const html = buildReportHtml(sampleReport({
    name: 'Total Protein',
    parameters: [{ parameter_name: 'Total Protein, Serum', value: '7.2', unit: 'g/dL' }],
    additional_report_rows_json: JSON.stringify([{
      investigation: 'Manual smear review',
      result: 'No abnormal cells',
      referenceValue: 'Not detected',
      unit: '',
    }]),
  }));
  const addedRow = '<tr data-additional-report-row><td>Manual smear review</td><td>No abnormal cells</td><td>Not detected</td><td></td></tr>';
  assert.ok(html.includes(addedRow));
  assert.doesNotMatch(html, /Additional Test Details|<section class="additional-report-rows"/);
  const rowPosition = html.indexOf(addedRow);
  const precedingTable = html.lastIndexOf('<table class="results-table', rowPosition);
  const endOfTable = html.indexOf('</table>', rowPosition);
  assert.ok(precedingTable >= 0 && rowPosition < endOfTable, 'the added row remains in the results table');
});

test('the per-test plus editor provides both note and additional-test-row entry choices', () => {
  const source = fs.readFileSync(require.resolve('../frontend/scripts/common.js'), 'utf8');
  assert.match(source, /function renderResultAdditionalText/);
  assert.match(source, /Text box/);
  assert.match(source, /Test addition/);
  assert.match(source, /Investigation/);
  assert.match(source, /Reference Value/);
  assert.match(source, /data-additional-test-row-add/);
  assert.match(source, /data-additional-text-suggestions/);
  assert.match(source, /data-additional-row-suggestions/);
  assert.match(source, /test-addition-suggestions/);
  assert.match(source, /Previously used text/);
  assert.match(source, /Previously used test additions/);
  assert.match(source, /function getAdditionalReportRowsFromForm/);
  assert.match(source, /function savePendingResultAdditionalText/);
  assert.match(source, /event\.preventDefault\(\);\s*event\.stopPropagation\(\);\s*const row = removeButton\.closest\("\[data-additional-test-row\]"\);\s*row\?\.remove\(\);/);
  assert.doesNotMatch(source, /row\?\.remove\(\);\s*if \(rows && !rows\.children\.length\) rows\.insertAdjacentHTML/);
});

test('result API saves, reloads, finalizes and clears per-test advice without changing other tests', async () => {
  const connection = require('../src/db/connection');
  await connection.switchDatabasePath(':memory:');
    const { run, get } = require('../src/db/helpers');
  try {
    await run('CREATE TABLE users (id INTEGER PRIMARY KEY, full_name TEXT)');
    await run('CREATE TABLE patients (id INTEGER PRIMARY KEY, patient_code TEXT, name TEXT, age INTEGER, gender TEXT, phone TEXT)');
    await run('CREATE TABLE doctors (id INTEGER PRIMARY KEY, name TEXT, commission_percent REAL)');
    await run('CREATE TABLE associates (id INTEGER PRIMARY KEY, name TEXT, associate_code TEXT)');
    await run('CREATE TABLE visits (id INTEGER PRIMARY KEY, patient_id INTEGER, doctor_id INTEGER, associate_id INTEGER, bill_no TEXT, status TEXT, created_at TEXT)');
    await run('CREATE TABLE tests (id INTEGER PRIMARY KEY, name TEXT, category TEXT, code TEXT, sample_type TEXT, turnaround_hours INTEGER, report_body TEXT, price REAL, active INTEGER DEFAULT 1)');
    await run("CREATE TABLE visit_tests (id INTEGER PRIMARY KEY, visit_id INTEGER, test_id INTEGER, assigned_to INTEGER, status TEXT, result_entered_at TEXT, finalized_at TEXT, custom_test_name TEXT, custom_test_price REAL, external_lab_name TEXT, is_outside INTEGER, cbc_differential_json TEXT, additional_report_text TEXT NOT NULL DEFAULT '', additional_report_rows_json TEXT NOT NULL DEFAULT '[]', additional_report_blocks_json TEXT)");
    await run("CREATE TABLE report_addition_templates (id INTEGER PRIMARY KEY, test_id INTEGER NOT NULL, content_type TEXT NOT NULL, content TEXT NOT NULL, usage_count INTEGER NOT NULL DEFAULT 1, created_at TEXT, updated_at TEXT, UNIQUE(test_id, content_type, content))");
    await run('CREATE TABLE test_parameters (id INTEGER PRIMARY KEY, test_id INTEGER, parameter_name TEXT, unit TEXT, normal_range TEXT, reference_value_customized INTEGER NOT NULL DEFAULT 0, entry_mode TEXT, calculation_formula TEXT, calculation_precision INTEGER, display_order INTEGER, bold_lower_limit REAL, bold_upper_limit REAL)');
    await run('CREATE TABLE results (id INTEGER PRIMARY KEY, visit_test_id INTEGER, parameter_name TEXT, value TEXT, unit TEXT, normal_range TEXT, reference_value_customized INTEGER NOT NULL DEFAULT 0, entry_mode TEXT, include_in_report INTEGER NOT NULL DEFAULT 1, value_bold INTEGER NOT NULL DEFAULT 0, auto_bold INTEGER NOT NULL DEFAULT 0, range_direction TEXT, entered_by INTEGER, entered_at TEXT)');
    await run('CREATE TABLE reports (id INTEGER PRIMARY KEY, visit_id INTEGER, report_no TEXT, generated_by INTEGER, finalized INTEGER, finalized_at TEXT, display_received_at TEXT, display_reported_at TEXT)');
    await run('CREATE TABLE test_bundle_items (bundle_test_id INTEGER, component_test_id INTEGER, display_order INTEGER)');
    await run('CREATE TABLE logs (user_id INTEGER, action TEXT, entity_type TEXT, entity_id TEXT, meta TEXT, created_at TEXT)');
    await run('CREATE TABLE report_user_actions (id INTEGER PRIMARY KEY, report_id INTEGER, user_id INTEGER, edit_count INTEGER, print_count INTEGER, updated_at TEXT)');
    await run("INSERT INTO users VALUES (7, 'Test Technician'), (8, 'Other Technician')");
    await run("INSERT INTO patients VALUES (1, 'SAMPLE', 'Sample Patient', 35, 'Male', '')");
    await run("INSERT INTO visits VALUES (1, 1, NULL, NULL, 'SAMPLE-BILL', 'registered', CURRENT_TIMESTAMP)");
    await run("INSERT INTO tests (id, name, category) VALUES (1, 'Total Protein', 'Biochemistry'), (2, 'Albumin', 'Biochemistry')");
    await run("INSERT INTO test_parameters (test_id,parameter_name,unit,normal_range,entry_mode,display_order,bold_lower_limit,bold_upper_limit) VALUES (1,'Total Protein, Serum','g/dL','Lab-specific printed range','manual',1,4,7)");
    await run("INSERT INTO visit_tests (id, visit_id, test_id, assigned_to, status) VALUES (1, 1, 1, 7, 'pending'), (2, 1, 2, 7, 'completed')");
    await run("INSERT INTO reports (id, visit_id, report_no, generated_by, finalized, finalized_at) VALUES (1, 1, 'SAMPLE-RPT', 7, 0, NULL)");
    const { visitRouter, getReportBundle } = require('../src/routes/visitRoutes');
    const user = { id: 7, role: ROLES.BLOOD_SAMPLE_TECHNICIAN, permissions: [PERMISSIONS.ENTER_BLOOD_RESULTS, PERMISSIONS.FINALIZE_REPORTS], accessControls: { multiple_report_edit: true } };
    function request(method, path, body = {}, requestUser = user, params = { id: '1' }) {
      const route = visitRouter.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route;
      return new Promise((resolve, reject) => {
        let index = 0;
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.body = data; resolve(this); return this; } };
        const req = { user: requestUser, params, body, query: {} };
        function next(error) {
          if (error) return reject(error);
          const layer = route.stack[index++];
          if (!layer) return reject(new Error('No response'));
          Promise.resolve(layer.handle(req, res, next)).catch(reject);
        }
        next();
      });
    }
    const additionalRows = [{ investigation: 'Manual smear review', result: 'No abnormal cells', referenceValue: 'Not detected', unit: '' }];
    const payload = { visitTestId: 1, parameters: [{ parameter_name: 'Total Protein, Serum', value: '7.2', unit: 'g/dL', value_bold: false }], additionalReportText: 'Advice <b>literal</b>\nSecond line', additionalReportRows: additionalRows };
    const receptionist = { ...user, role: ROLES.RECEPTIONIST };
    const otherTechView = await request('get', '/:id', {}, { ...user, id: 8 });
    assert.equal(otherTechView.statusCode, 200);
    assert.deepEqual(otherTechView.body.tests.map(test => test.name), ['Total Protein', 'Albumin'], 'technician sees registration order');
    assert.equal((await request('post', '/:id/results', payload, receptionist)).statusCode, 200, 'a receptionist with blood result permission can save');
    assert.equal((await get('SELECT additional_report_text FROM visit_tests WHERE id = 1')).additional_report_text, payload.additionalReportText);
    assert.equal((await get('SELECT additional_report_rows_json FROM visit_tests WHERE id = 1')).additional_report_rows_json, JSON.stringify(additionalRows));
    assert.equal((await get("SELECT COUNT(*) AS count FROM report_addition_templates WHERE test_id = 1")).count, 2);
    const suggestions = await request('get', '/test-addition-suggestions/:testId', {}, user, { testId: '1' });
    assert.deepEqual(suggestions.body.textSuggestions, [payload.additionalReportText]);
    assert.deepEqual(suggestions.body.rowSuggestions, additionalRows);
    assert.equal((await request('get', '/test-addition-suggestions/:testId', {}, receptionist, { testId:'1' })).statusCode,200);
    assert.equal((await request('post', '/:id/results', payload, { ...receptionist, permissions: [PERMISSIONS.FINALIZE_REPORTS] })).statusCode,403);
    assert.equal((await request('post', '/:id/finalize-report', {}, { ...receptionist, permissions: [PERMISSIONS.ENTER_BLOOD_RESULTS] })).statusCode,403);
    assert.equal((await get('SELECT additional_report_text FROM visit_tests WHERE id = 2')).additional_report_text, '');
    const reopened = await request('get', '/:id');
    assert.equal(reopened.body.tests.find(entry => entry.id === 1).results[0].value_bold, 0);
    assert.equal(reopened.body.tests.find(entry => entry.id === 1).results[0].auto_bold, 1);
    assert.equal(reopened.body.tests.find(entry => entry.id === 1).additional_report_text, payload.additionalReportText);
    assert.deepEqual(JSON.parse(reopened.body.tests.find(entry => entry.id === 1).additional_report_rows_json), additionalRows);
    const bundle = await getReportBundle(1);
    assert.equal(bundle.tests[0].parameters[0].value_bold, 0);
    assert.equal(bundle.tests[0].parameters[0].auto_bold, 1);
    assert.equal(bundle.tests[0].parameters[0].range_direction, 'high');
    assert.match(buildReportHtml({ ...bundle, embeddedPreview: true }), /color:#d32f2f;font-weight:700">7\.2/);
    assert.equal(bundle.tests[0].additional_report_text, payload.additionalReportText);
    assert.match(buildReportHtml({ ...bundle, embeddedPreview: true }), /Advice &lt;b&gt;literal&lt;\/b&gt;\nSecond line/);
    assert.match(buildReportHtml({ ...bundle, embeddedPreview: true }), /Manual smear review/);
    assert.match(buildReportHtml({ ...bundle, embeddedPreview: true }), /No abnormal cells/);
    const excludedPayload = { ...payload, parameters: [{ ...payload.parameters[0], include_in_report: false }] };
    await request('post', '/:id/results', excludedPayload);
    assert.equal((await get('SELECT include_in_report FROM results WHERE visit_test_id = 1')).include_in_report, 0);
    const excludedBundle = await getReportBundle(1);
    const excludedHtml = buildReportHtml({ ...excludedBundle, embeddedPreview: true });
    assert.doesNotMatch(excludedHtml, /<td>Total Protein, Serum<\/td>/);
    assert.doesNotMatch(excludedHtml, /<td>7\.2<\/td>/);
    assert.equal((await request('get', '/:id')).body.tests.find(entry => entry.id === 1).results[0].include_in_report, 0);
    await request('post', '/:id/results', payload);
    assert.equal((await get('SELECT include_in_report FROM results WHERE visit_test_id = 1')).include_in_report, 0, 'older clients preserve the saved inclusion choice');
    payload.parameters[0].include_in_report = true;
    await request('post', '/:id/results', payload);
    const noNote = { ...payload }; delete noNote.additionalReportText;
    await request('post', '/:id/results', noNote);
    assert.equal((await get('SELECT additional_report_text FROM visit_tests WHERE id = 1')).additional_report_text, payload.additionalReportText, 'older clients preserve the saved text');
    assert.equal((await get('SELECT additional_report_rows_json FROM visit_tests WHERE id = 1')).additional_report_rows_json, JSON.stringify(additionalRows), 'older clients preserve saved additional rows');
    const invalid = await request('post', '/:id/results', { ...payload, additionalReportText: {} });
    assert.equal(invalid.statusCode, 400);
    const invalidRows = await request('post', '/:id/results', { ...payload, additionalReportRows: [{}] });
    assert.equal(invalidRows.statusCode, 200);
    assert.equal((await get('SELECT additional_report_rows_json FROM visit_tests WHERE id = 1')).additional_report_rows_json, '[]');
    await request('post', '/:id/results', payload);
    const denied = await request('post', '/:id/results', payload, { ...user, permissions: [] });
    assert.equal(denied.statusCode, 403);
    const legacyPermissionDenied = await request('post', '/:id/results', payload, {
      ...user,
      role: ROLES.DIAGNOSTIC_TECHNICIAN,
      permissions: [PERMISSIONS.ENTER_RESULTS, PERMISSIONS.FINALIZE_REPORTS],
    });
    assert.equal(legacyPermissionDenied.statusCode, 403);
    await run("INSERT INTO tests (id, name, code, category, sample_type) VALUES (3, 'FBS & PPBS (Fasting & Postprandial Blood Sugar)', 'FBS_PPBS', 'Biochemistry', 'Plasma')");
    await run("INSERT INTO visit_tests (id, visit_id, test_id, assigned_to, status) VALUES (3, 1, 3, 8, 'pending')");
    await run("INSERT INTO test_parameters (test_id,parameter_name,unit,normal_range,entry_mode,display_order) VALUES (3,'Glucose, Fasting, Plasma','mg/dL','70 - 100','manual',1), (3,'Glucose, Post Prandial, 2 Hours, Plasma','mg/dL','100 - 140','manual',2)");
    await run("INSERT INTO tests (id, name, code, category) VALUES (4, 'USG Whole Abdomen', 'USG', 'Radiology')");
    await run("INSERT INTO visit_tests (id, visit_id, test_id, assigned_to, status) VALUES (4, 1, 4, 8, 'pending')");
    const firstTech = await request('get', '/:id');
    assert.equal(firstTech.body.tests.some(test => test.id === 1), true);
    assert.equal(firstTech.body.tests.some(test => test.id === 3), true, 'both pathology tests are visible even with different assignments');
    assert.equal(firstTech.body.tests.some(test => test.id === 4), false, 'another technician’s imaging test remains restricted');
    const noBloodPermission = await request('get', '/:id', {}, { ...user, permissions: [PERMISSIONS.VIEW_REPORTS] });
    assert.equal(noBloodPermission.body.tests.some(test => test.id === 3), false);
    await run("INSERT INTO tests (id, name, code, category) VALUES (5, 'CBC (Complete Blood Count)', 'CBC', 'Hematology')");
    await run("INSERT INTO visit_tests (id, visit_id, test_id, assigned_to, status) VALUES (5, 1, 5, 7, 'pending')");
    const cbc = {
      visitTestId: 5,
      parameters: [{parameter_name:'Basophils',value:'1',include_in_report:false}],
      differentialAddition: {text:'DLC <note>',rows:[{investigation:'Extra DLC row',result:'7',referenceValue:'',unit:'%'}]},
      additionalReportText:'Final CBC note',
      additionalReportRows:[{investigation:'Final CBC row',result:'8'}],
    };
    assert.equal((await request('post', '/:id/results', cbc)).statusCode,200);
    const reopenedCbc = (await request('get','/:id')).body.tests.find(t => t.id === 5);
    assert.deepEqual(JSON.parse(reopenedCbc.cbc_differential_json),cbc.differentialAddition);
    const cbcBundle = await getReportBundle(1);
    const cbcHtml = buildReportHtml({...cbcBundle,tests:cbcBundle.tests.filter(t=>t.test_id===5)});
    const markers = ['DIFFERENTIAL COUNT','Extra DLC row','DLC &lt;note&gt;','RED BLOOD CELL INDICES','Final CBC row','Final CBC note'];
    let position=-1;
    for (const marker of markers) {
      assert.ok(cbcHtml.indexOf(marker)>position, marker);
      position=cbcHtml.indexOf(marker);
    }
    assert.equal(cbcHtml.split('Extra DLC row').length,2);
    const firstNote = 'LABSHIELD-RICH-1:' + JSON.stringify([['First <note>', true]]);
    const mixed = {
      visitTestId: cbc.visitTestId, parameters: cbc.parameters,
      differentialAddition: { blocks: [
        {text:'Before DLC row'}, {rows:cbc.differentialAddition.rows}, {text:'After DLC row'},
      ] },
      additionalReportBlocks: [
        {text:firstNote}, {rows:additionalRows}, {text:'Between tests'},
        {rows:[{investigation:'Second manual test', result:'0', unit:'%', referenceValue:'2-4'}]},
        {text:'Last note'},
      ],
    };
    assert.equal((await request('post','/:id/results',mixed)).statusCode,200);
    const savedMixed = (await request('get','/:id')).body.tests.find(t => t.id === 5);
    assert.deepEqual(JSON.parse(savedMixed.cbc_differential_json).blocks, mixed.differentialAddition.blocks);
    assert.deepEqual(JSON.parse(savedMixed.additional_report_blocks_json), mixed.additionalReportBlocks);
    const mixedBundle = await getReportBundle(1);
    const output = buildReportHtml({...mixedBundle,tests:mixedBundle.tests.filter(t=>t.test_id===5)});
    position = -1;
    for (const marker of ['DIFFERENTIAL COUNT', 'Before DLC row', 'Extra DLC row', 'After DLC row',
      'RED BLOOD CELL INDICES', '<strong>First &lt;note&gt;</strong>', 'Manual smear review',
      'Between tests', 'Second manual test', 'Last note']) {
      assert.ok(output.indexOf(marker) > position, marker);
      assert.equal(output.split(marker).length, 2, marker + ' printed exactly once');
      position = output.indexOf(marker);
    }
    const templates = (await request('get','/test-addition-suggestions/:testId',{},user,{ testId:'5' })).body;
    assert.ok(templates.textSuggestions.includes(firstNote) && templates.textSuggestions.includes('Between tests'));
    for (const blocks of [[{text:4}], [{rows:[{result:'1'}],text:'two types'}],
      [{text:'t'.repeat(15000)},{text:'x'.repeat(6000)}],
      [{rows:Array(50).fill(additionalRows[0])},{rows:additionalRows}]]) {
      assert.equal((await request('post','/:id/results',{...mixed,additionalReportBlocks:blocks})).statusCode,400);
    }
    assert.deepEqual(JSON.parse((await get('SELECT additional_report_blocks_json FROM visit_tests WHERE id=5')).additional_report_blocks_json),mixed.additionalReportBlocks);
    assert.equal((await request('post','/:id/results',{...cbc,differentialAddition:{text:'',rows:[]}})).statusCode,200);
    assert.equal((await get('SELECT additional_report_blocks_json FROM visit_tests WHERE id=5')).additional_report_blocks_json,null);
    assert.equal((await get('SELECT additional_report_text FROM visit_tests WHERE id=5')).additional_report_text,'Final CBC note');
    const glucoseBefore = (await getReportBundle(1)).tests.find(test => test.test_id === 3);
    assert.deepEqual(glucoseBefore.parameters, [], 'a billed test can appear on the report before results are entered');
    const secondTech = await request('get', '/:id', {}, { ...user, id: 8 });
    assert.equal(secondTech.body.tests.some(test => test.id === 3), true, 'the assigned technician can see the combined test');
    const glucosePayload = { visitTestId: 3, parameters: [
      { parameter_name: 'Glucose, Fasting, Plasma', value: '89' },
      { parameter_name: 'Glucose, Post Prandial, 2 Hours, Plasma', value: '125' },
    ] };
    assert.equal((await request('post', '/:id/results', glucosePayload, { ...user, permissions: [PERMISSIONS.VIEW_REPORTS] })).statusCode, 403);
    assert.equal((await request('post', '/:id/results', glucosePayload, user)).statusCode, 200, 'a user with blood result permission can save both glucose values');
    assert.equal((await get('SELECT entered_by FROM results WHERE visit_test_id = 3 LIMIT 1')).entered_by, 7, 'the actual person entering the result is retained');
    assert.equal((await get('SELECT assigned_to FROM visit_tests WHERE id = 3')).assigned_to, 8, 'result entry does not silently change the assignment');
    const glucoseAfter = (await getReportBundle(1)).tests.find(test => test.test_id === 3);
    const glucoseHtml = buildReportHtml({ ...sampleReport(glucoseAfter), tests: [glucoseAfter] });
    assert.match(glucoseHtml, />89<\/span>/);
    assert.match(glucoseHtml, />125<\/span>/);
    await run("CREATE TRIGGER fail_result_write BEFORE INSERT ON results WHEN NEW.value = 'FAIL' BEGIN SELECT RAISE(ABORT, 'Simulated save failure'); END");
    await assert.rejects(request('post', '/:id/results', { ...payload, parameters: [{ parameter_name: 'Total Protein, Serum', value: 'FAIL' }], additionalReportText: 'Failed advice' }), /Simulated save failure/);
    assert.equal((await get('SELECT value FROM results WHERE visit_test_id = 1')).value, '7.2');
    assert.equal((await get('SELECT additional_report_text FROM visit_tests WHERE id = 1')).additional_report_text, payload.additionalReportText);
    await run('DROP TRIGGER fail_result_write');
    await request('post', '/:id/results', { ...payload, additionalReportText: '' });
    assert.equal((await get('SELECT additional_report_text FROM visit_tests WHERE id = 1')).additional_report_text, '');
    await request('post', '/:id/results', payload);
    await run("UPDATE visit_tests SET status = 'pending' WHERE id = 2");
    const receivedAt = '2020-01-02T03:00:00.000Z', reportedAt = '2020-01-03T04:00:00.000Z';
    assert.equal((await request('post', '/:id/finalize-report', { receivedAt, reportedAt }, receptionist)).statusCode, 200, 'a receptionist with both permissions can finalize');
    assert.equal((await get('SELECT status FROM visit_tests WHERE id = 2')).status, 'pending', 'an untouched test is not falsely marked as completed');
    assert.equal((await get('SELECT value FROM results WHERE visit_test_id = 1')).value, '7.2');
    assert.equal((await get('SELECT finalized FROM reports WHERE id = 1')).finalized, 1);
    const ordinary = {...receptionist, accessControls:{}};
    for (const actor of [ordinary, {...ordinary,id:8,role:ROLES.BLOOD_SAMPLE_TECHNICIAN}]) {
      assert.equal((await request('post','/:id/results',payload,actor)).statusCode,403,'first correction is restricted');
      assert.equal((await request('post','/:id/finalize-report',{reportedAt:receivedAt},actor)).statusCode,403);
    }
    assert.equal((await request('get','/:id')).body.visit.report_finalized,1);
    const savedDates = await get('SELECT display_received_at, display_reported_at, finalized_at FROM reports WHERE id = 1');
    assert.equal(savedDates.display_received_at, receivedAt);
    assert.equal(savedDates.display_reported_at, reportedAt);
    assert.notEqual(savedDates.finalized_at, reportedAt);
    const finalizationLog = await get("SELECT created_at, meta FROM logs WHERE action = 'report_finalized'");
    assert.equal(JSON.parse(finalizationLog.meta).reportedAt, reportedAt);
    assert.notEqual(finalizationLog.created_at, reportedAt);
    const datedBundle = await getReportBundle(1);
    const datedHtml = buildReportHtml({ ...datedBundle, embeddedPreview: true });
    assert.match(datedHtml, /<strong>Received on:<\/strong>[^<]*2020/);
    assert.match(datedHtml, /<strong>Reported on:<\/strong>[^<]*2020/);
    assert.equal((await request('get', '/:id')).body.visit.report_display_received_at, receivedAt);
    await request('post', '/:id/finalize-report');
    assert.equal((await get('SELECT display_reported_at FROM reports WHERE id = 1')).display_reported_at, reportedAt, 'older clients retain display dates');
    assert.equal((await getReportBundle(1)).tests[0].additional_report_text, payload.additionalReportText);
    for (const value of ['7.4','7.6']) {
      const update = { ...payload, parameters: [{ ...payload.parameters[0], value }] };
      assert.equal((await request('post','/:id/results',update,receptionist)).statusCode,200);
      assert.equal((await request('post','/:id/finalize-report',{},receptionist)).statusCode,200);
      const reopened = (await request('get','/:id',{},receptionist)).body.tests;
      assert.deepEqual(reopened.map(test=>test.id), [1,2,3,4,5], 'reopened results retain registration order');
      assert.equal(reopened[0].results[0].value,value);
    }
    assert.equal((await request('post','/:id/results',payload,{...user,accessControls:{}})).statusCode,403);
  } finally {
    await connection.closeDatabase();
  }
});
