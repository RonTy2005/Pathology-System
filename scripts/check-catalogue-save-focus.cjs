const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const source = fs.readFileSync(path.join(__dirname, '../frontend/scripts/admin.js'), 'utf8');
  const start = source.indexOf('document.getElementById("testForm").addEventListener("submit"');
  const end = source.indexOf('\ndocument.getElementById("backupBtn")', start);
  assert.ok(start >= 0 && end > start);
  const win = new BrowserWindow({ show: false });
  try {
    await win.loadURL('data:text/html,<form id="testForm"><input id="editingTestId" value="42"><input id="testName" value="CBC"><input id="testCode"><input id="testCategory"><input id="testSampleType"><input id="testPrice" value="100"><input id="testTurnaroundHours" value="24"><button id="saveTestBtn" type="submit">Update test</button></form><input id="testCatalogSearch"><input id="otherField"><div id="testMessage"></div>');
    await win.webContents.executeJavaScript(`
      window.testCatalogSearch = document.getElementById('testCatalogSearch');
      window.canManageTests = () => true;
      window.getTestParametersFromEditor = () => [];
      window.getReportBodyEditorValue = () => '';
      window.API = { request: async (url, options) => { window.savedRequest = {url, method:options.method}; if (window.failSave) throw Error('Save failed'); } };
      window.showMessage = (id, message, error) => { document.getElementById(id).textContent=message; window.messageIsError=!!error; };
      window.resetTestForm = () => { document.getElementById('testForm').reset(); document.getElementById('editingTestId').value=''; };
      window.loadTests = async () => {};
      window.alert = () => { throw Error('Blocking alert displayed'); };
      ${source.slice(start, end)}
    `);
    const result = await win.webContents.executeJavaScript(`new Promise(resolve => {
      document.getElementById('saveTestBtn').focus();
      document.getElementById('testForm').dispatchEvent(new Event('submit', {bubbles:true,cancelable:true}));
      setTimeout(() => { const focused=document.activeElement.id; document.execCommand('insertText',false,'thyroid'); resolve({focused,search:testCatalogSearch.value,message:document.getElementById('testMessage').textContent,request:window.savedRequest,disabled:document.getElementById('saveTestBtn').disabled}); },50);
    })`);
    assert.deepEqual(result, { focused:'testCatalogSearch', search:'thyroid', message:'Test updated successfully', request:{url:'/api/tests/42',method:'PUT'}, disabled:false });
    const failure = await win.webContents.executeJavaScript(`new Promise(resolve => {
      window.failSave=true;document.getElementById('editingTestId').value='42';document.getElementById('testName').value='Unsaved edit';
      document.getElementById('testForm').dispatchEvent(new Event('submit', {bubbles:true,cancelable:true}));
      setTimeout(() => resolve({message:document.getElementById('testMessage').textContent, name:document.getElementById('testName').value, disabled:document.getElementById('saveTestBtn').disabled}), 50);
    })`);
    assert.deepEqual(failure,{message:'Save failed',name:'Unsaved edit',disabled:false});
    console.log('Catalogue update restores typing and preserves edits on failure.');
  } finally { win.destroy(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
