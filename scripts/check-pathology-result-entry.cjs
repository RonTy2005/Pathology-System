const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const root = path.resolve(__dirname, '../frontend/scripts');
  const reception = fs.readFileSync(path.join(root, 'reception.js'), 'utf8');
  const entry = reception.slice(reception.indexOf('async function loadResultsVisit('), reception.indexOf('\nasync function saveResultsForm('));
  const output = reception.slice(reception.indexOf('function openResultsVisitReport('), reception.indexOf('resultsNextReportBtn.addEventListener('));
  const reports = reception.slice(reception.indexOf('async function loadReportVisits('), reception.indexOf('document.getElementById("cancelPaymentBtn").addEventListener'));
  const saveAll = reception.slice(reception.indexOf('resultsSaveAllBtn.addEventListener("click"'), reception.indexOf('// Removed duplicate setDefaultResultsDateRange'));
  const server = http.createServer((req, res) => {
    if (req.url === '/common.js' || req.url === '/reportEligibility.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(fs.readFileSync(path.join(root, req.url.slice(1))));
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><div id="resultsSelectedPatient"></div><div id="resultsReportDates"></div><div id="resultsSearchResults"></div><div id="resultsActions"></div><div id="resultsVisitDetails"></div><button id="resultsSaveAllBtn"></button><button id="resultsFinalizeBtn"></button><button id="resultsPrintBtn"></button><button id="resultsViewReportBtn"></button><button id="resultsNextReportBtn"></button><script src="/reportEligibility.js"></script><script src="/common.js"></script><script>
      let resultsVisitRequest = 0, activeResultsVisitId;
      hasPermission = () => true;
      showSelectedResultPatient = () => {};
      syncSelectedResultVisit = () => {};
      renderReportDateControls = () => {};
      const tests = [
        { id: 11, test_id: 1, name: 'Hb', category: 'Biochemistry', status: 'pending', technician_name: 'Technician A', results: [] },
        { id: 12, test_id: 2, name: 'FBS & PPBS (Fasting & Postprandial Blood Sugar)', category: 'Biochemistry', status: 'pending', technician_name: 'Technician B', results: [] }
      ];
      const requests = [];
      const visit = { report_finalized: 0 };
      API.request = async url => {
        requests.push(url);
        if (url === '/api/visits/1') return { visit, tests };
        if (url.startsWith('/api/tests?')) {
          const params = new URL(url, location.href).searchParams;
          if (params.get('resultEntry') !== '1') throw Error('Missing result entry order');
          if (params.get('testIds') !== '1,2') throw Error('Expected a single request for both test IDs');
          return { tests: tests.slice().reverse().map(test => {
            const names = test.test_id === 1 ? ['Hemoglobin (Hb)'] : ['Glucose, Fasting, Plasma', 'Glucose, Post Prandial, 2 Hours, Plasma'];
            return { id: test.test_id, name: test.name, parameters: names.map(parameter_name => ({ parameter_name })) };
          }) };
        }
        return {};
      };
      const savedIds=[];
      const saveResultsForm=async form=>savedIds.push(form.dataset.visitTestId);
      const reportsList = document.body.appendChild(document.createElement('div'));
      const escapeHtml = escapeResultFieldHtml;
      const resultsMessage = document.body.appendChild(document.createElement('p'));
      resultsMessage.id = 'resultsMessage';
      ${output}
      ${reports}
      ${entry}
      ${saveAll}
      loadResultsVisit(1).then(() => { window.entryReady = true; }).catch(error => { window.entryError = String(error); });
    </script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const win = new BrowserWindow({ show: false, width: 1100, height: 700 });
  try {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
    const state = await win.webContents.executeJavaScript(`new Promise(resolve => {
      const check = () => {
        if (window.entryReady || window.entryError) return resolve({ error: window.entryError, cards: [...document.querySelectorAll('[data-result-form]')].map(form => ({id: form.dataset.visitTestId, fields: [...form.querySelectorAll('[data-parameter-row]')].map(row => row.dataset.parameterName)})) });
        setTimeout(check, 20);
      }; check();
    })`);
    assert.equal(state.error, undefined);
    assert.deepEqual(await win.webContents.executeJavaScript('requests'), [
      '/api/visits/1', '/api/tests?resultEntry=1&testIds=1,2',
    ]);
    assert.deepEqual(state.cards, [
      { id: '11', fields: ['Hemoglobin (Hb)'] },
      { id: '12', fields: ['Glucose, Fasting, Plasma', 'Glucose, Post Prandial, 2 Hours, Plasma'] },
    ]);
    const cardText = await win.webContents.executeJavaScript(
      `Array.from(document.querySelectorAll('[data-result-form]'), form => form.textContent)`
    );
    for (const text of cardText) {
      assert.match(text, /Status: pending/);
      assert.doesNotMatch(text, /Assigned to|Unassigned|Technician:|Technician [AB]/i);
    }
    const locks = await win.webContents.executeJavaScript(`(async()=>{
      tests[0].status='reported';
      const states=[];
      for(const [entry,edit] of [[true,true],[true,false],[false,true]]){
        hasPermission=()=>entry;
        hasAccessControl=key=>key==='multiple_report_edit' && edit;
        await loadResultsVisit(1);
        const card=document.querySelector('[data-result-form]');
        states.push(['button[type=submit]','[data-include-in-report]','[data-parameter-row] input:not([type=checkbox])'].map(selector=>card.querySelector(selector).disabled));
      }
      return states;
    })()`);
    assert.deepEqual(locks,[[false,false,false],[true,true,true],[true,true,true]]);
    const saved=await win.webContents.executeJavaScript(`(async()=>{
      hasPermission=()=>true;
      hasAccessControl=()=>false;
      await loadResultsVisit(1);
      document.querySelectorAll('[data-parameter-row] input:not([type=checkbox])').forEach(input=>input.value='10');
      resultsSaveAllBtn.click();
      await Promise.resolve();
      return savedIds;
    })()`);
    assert.deepEqual(saved,['12']);
    const afterFinalize=await win.webContents.executeJavaScript(`(async()=>{
      const states=[];
      visit.report_finalized = 1;
      for(const edit of [false,true]){
        hasAccessControl=()=>edit;
        await loadResultsVisit(1);
        if (resultsPrintBtn.disabled || resultsViewReportBtn.disabled) throw Error('Saved report unavailable');
        states.push([resultsSaveAllBtn.disabled,resultsFinalizeBtn.disabled,
          resultsVisitDetails.querySelector('[data-visit-test-id="12"] input:not([type=checkbox])').disabled]);
      }
      return states;
    })()`);
    assert.deepEqual(afterFinalize,[[true,true,true],[false,false,false]]);
    const selection = await win.webContents.executeJavaScript(`(async () => {
      hasAccessControl = () => false;
      hasPermission = permission => permission !== 'print_reports';
      await loadResultsVisit(1);
      if (!resultsPrintBtn.disabled || resultsViewReportBtn.disabled) throw Error('Print permission not respected');
      hasPermission = () => true;
      await loadResultsVisit(1);
      const boxes = resultsVisitDetails.querySelectorAll('[data-report-body-visit]');
      if (boxes.length !== 2 || ![...boxes].every(box => box.checked && !box.disabled)) throw Error('Report choices should be enabled after finalization');
      const calls = [];
      const preview = document.body.appendChild(document.createElement('iframe'));
      window.open = () => preview.contentWindow;
      window.fetch = async url => {
        calls.push(url);
        return new Response('<html><body>Selected report</body></html>');
      };
      API.request = async url => {
        if (url.includes('reportBodies=1')) return {visits: [
          {id: 1, status: 'reported', reportBodies: tests},
          {id: 2, status: 'reported', reportBodies: [{id: 13, name: 'Hb'}]}
        ]};
        calls.push(url);
      };
      printHtmlInHiddenFrame = frame => { calls.push('printed'); frame.remove(); };
      const settle = () => new Promise(resolve => setTimeout(resolve, 30));
      boxes[0].click();
      if (!resultsVisitDetails.querySelector('[data-include-in-report]').checked) throw Error('Parameter selection changed');
      resultsViewReportBtn.click();
      await settle();
      if (!preview.contentDocument.querySelector('.lab-preview-print')) throw Error('Missing preview print button');
      await loadReportVisits();
      const choices = reportsList.querySelectorAll('[data-report-body-visit]');
      if (choices.length !== 3 || choices[0].checked || !choices[1].checked || !choices[2].checked) throw Error('Selections did not stay with their visit');
      reportsList.querySelector('[data-print-report]').click();
      await settle();
      choices[1].click();
      resultsPrintBtn.click();
      resultsViewReportBtn.click();
      await settle();
      if (!resultsMessage.textContent.includes('Select at least one')) throw Error('Missing empty selection warning');
      boxes[0].click();
      resultsPrintBtn.click();
      await settle();
      boxes[1].click();
      reportsList.querySelector('[data-view-report]').click();
      await settle();
      return {calls, savedIds};
    })()`);
    assert.deepEqual(selection, {calls: [
      '/api/visits/1/report?format=html&visitTestIds=12',
      '/api/visits/1/report?format=html&print=1&visitTestIds=12', '/api/visits/1/print', 'printed',
      '/api/visits/1/report?format=html&print=1&visitTestIds=11', '/api/visits/1/print', 'printed',
      '/api/visits/1/report?format=html',
    ], savedIds: ['12']});
    console.log('Finalized report selection works across entry, preview and print without editing results.');
    console.log('Reception result entry shows Hb and both fasting/PP fields together.');
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
