const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { buildReportHtml } = require('../src/utils/reportFormatter');

async function main() {
  await app.whenReady();
  const win = new BrowserWindow({show:false});
  try {
    const html = buildReportHtml({
      patient:{id:'TEST',name:'Test Patient',age:30,gender:'Male'},
      visit:{bill_no:'TEST',created_at:'2026-01-01T00:00:00Z'},
      report:{finalized_at:'2026-01-01T00:00:00Z'},
      tests:[{name:'Test',category:'blood',parameters:[{parameter_name:'Result',value:'7',normal_range:'1 - 9'}]}],
      readOnlyView:true, embeddedPreview:true,
    });
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {media:'print'});
    const before = await win.webContents.executeJavaScript(`({content:getComputedStyle(document.querySelector('.main-content')).display, notice:getComputedStyle(document.querySelector('.view-only-print-notice')).display})`);
    assert.equal(before.content, 'none');
    assert.notEqual(before.notice, 'none');
    const after = await win.webContents.executeJavaScript(`document.body.classList.remove('report-read-only'); ({content:getComputedStyle(document.querySelector('.main-content')).display, notice:getComputedStyle(document.querySelector('.view-only-print-notice')).display})`);
    assert.notEqual(after.content, 'none');
    assert.equal(after.notice, 'none');
    console.log('Authorized preview printing shows the report instead of the read-only notice.');
  } finally { if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach(); win.destroy(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
