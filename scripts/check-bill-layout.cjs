const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { buildBillHtml } = require('../src/utils/billFormatter');
const { sampleBill } = require('./bill-layout-fixture.cjs');

async function main() {
  await app.whenReady();
  const win = new BrowserWindow({ show: false, width: 1100, height: 1300 });
  try {
    for (const count of [1, 2, 8, 10]) {
      const bill = sampleBill(count);
      bill.tests.forEach(test => {
        test.code = 'AMYLASE_LIPASE_EXTRA_LONG_TEST_CODE';
        test.name = 'A long laboratory service name that must wrap safely within its table cell';
      });
      bill.doctor.name = 'Dr. A long referring doctor name with qualifications and a long professional designation';
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildBillHtml(bill)));
      const result = await win.webContents.executeJavaScript(`(() => {
        const pages = Array.from(document.querySelectorAll('.bill-slip'));
        const cells = Array.from(document.querySelectorAll('.items-table td'));
        return {
          fullA4: pages.every(p => p.getBoundingClientRect().height >= 1122 && p.getBoundingClientRect().width > 790),
          cellsFit: cells.every(c => c.scrollWidth <= c.clientWidth + 1),
          footerVisible: (() => { const f = document.querySelector('.slip-footer').getBoundingClientRect(); const p = pages[pages.length - 1].getBoundingClientRect(); return f.bottom <= p.bottom + 1; })()
        };
      })()`);
      assert.deepEqual(result, { fullA4: true, cellsFit: true, footerVisible: true }, `${count} services`);
    }
    for (const [count, expectedPages] of [[12, 1], [20, 1], [42, 2]]) {
      const bill = sampleBill(count);
      bill.visit.collection_fee = 75;
      bill.patientPortalUrl = 'https://example.com/fixture';
      bill.tests.forEach((test, i) => { test.name = 'Service ' + (i + 1); });
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildBillHtml(bill)));
      const pdf = await win.webContents.printToPDF(require('../desktop/reportPdf').getPrintToPdfOptions());
      assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length, expectedPages, count + ' services in print');
    }
    console.log('Full A4 bills, long cell wrapping and footer visibility passed.');
  } finally { win.destroy(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
