const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { buildBillHtml } = require('../src/utils/billFormatter');
const { sampleBill } = require('./bill-layout-fixture.cjs');

async function main() {
  await app.whenReady();
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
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
        const sheet = pages[pages.length - 1].getBoundingClientRect();
        const signature = document.querySelector('.signatory').getBoundingClientRect();
        return {
          fullA4: pages.every(p => p.getBoundingClientRect().height >= 1122 && p.getBoundingClientRect().width > 790),
          cellsFit: cells.every(c => c.scrollWidth <= c.clientWidth + 1),
          stampSpaceMm: Math.round((sheet.bottom - signature.bottom) * 210 / sheet.width)
        };
      })()`);
      assert.deepEqual(result, { fullA4: true, cellsFit: true, stampSpaceMm: 25 }, `${count} services`);
    }
    for (const [count, expectedPages] of [[4, 1], [12, 1], [15, 1], [20, 1], [42, 2]]) {
      const bill = sampleBill(count);
      bill.visit.collection_fee = 75;
      bill.patientPortalUrl = 'https://example.com/fixture';
      bill.tests.forEach((test, i) => { test.name = 'Service ' + (i + 1); });
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildBillHtml(bill)));
      const pdf = await win.webContents.printToPDF(require('../desktop/reportPdf').getPrintToPdfOptions());
      const loading = getDocument({ data: new Uint8Array(pdf) });
      try {
        const receipt = await loading.promise;
        assert.equal(receipt.numPages, expectedPages, count + ' services in print');
        const lastPage = await receipt.getPage(receipt.numPages);
        const { items } = await lastPage.getTextContent();
        const signature = items.find(item => item.str === 'Authorised signatory');
        assert.ok(signature, 'Signature and stamp area on final page');
        const baselineMm = signature.transform[5] * 25.4 / 72;
        assert.ok(baselineMm >= 25 && (expectedPages > 1 || baselineMm <= 29), count + ' services leave room for a stamp');
      } finally { await loading.destroy(); }
    }
    console.log('A4 bills, long cell wrapping and stamp space in preview and print passed.');
  } finally { win.destroy(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
