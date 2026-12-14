const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');
const { buildReportHtml } = require('../src/utils/reportFormatter');

async function main() {
  await app.whenReady();
  const window = new BrowserWindow({ show: false, width: 1000, height: 900 });
  try {
    const html = buildReportHtml({
      patient: { id: 'QA-1', name: 'TEST PATIENT', age: 35, gender: 'Female' },
      visit: { bill_no: 'QA-1', created_at: '2026-09-20T09:30:00Z' },
      report: { report_no: 'QA-1', finalized_at: '2026-09-20T10:00:00Z' },
      tests: [{ name: '17-OH Progesterone', sample_type: 'Serum', parameters: [
        { parameter_name: '17-Hydroxyprogesterone, Serum', value: '1.25', unit: 'ng/mL', normal_range: '0.1 - 2.0' },
      ] }],
      reportHeaderSpaceMm: 44, reportFooterSpaceMm: 20,
      businessName: 'Test Laboratory', reportDoctorName: 'Dr. Test',
    });
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await window.webContents.executeJavaScript('window.__labReportPaginationPromise');
    const pages = await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.report-generated-page'), page => ({ text: page.innerText, overflow: page.querySelector('.report-generated-content').scrollHeight - page.querySelector('.report-generated-content').clientHeight }))`);
    assert.equal(pages.length, 1, 'A routine 17-OH Progesterone report should fit on one page');
    assert.ok(pages.every(page => page.overflow <= 1), 'Report content must not overflow the printable area');
    for (const text of ['1.25', '0.1 - 2.0', 'Adult female, follicular phase', 'not universal limits or diagnostic cut-offs']) assert.ok(pages[0].text.includes(text), `Missing report content: ${text}`);
    console.log('Routine 17-OH Progesterone report fits on one page without overflow.');
  } finally { window.destroy(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
