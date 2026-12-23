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
      API.request = async url => {
        if (url === '/api/visits/1') return { visit: {}, tests };
        if (url === '/api/visits/1/report') return { report: { finalized: false } };
        if (url.startsWith('/api/tests?query=')) {
          const name = decodeURIComponent(url.split('=')[1]);
          const test = tests.find(t => t.name === name);
          const names = test.test_id === 1 ? ['Hemoglobin (Hb)'] : ['Glucose, Fasting, Plasma', 'Glucose, Post Prandial, 2 Hours, Plasma'];
          return { tests: [{ id: test.test_id, name, parameters: names.map(parameter_name => ({ parameter_name })) }] };
        }
        return {};
      };
      ${entry}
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
    assert.deepEqual(state.cards, [
      { id: '11', fields: ['Hemoglobin (Hb)'] },
      { id: '12', fields: ['Glucose, Fasting, Plasma', 'Glucose, Post Prandial, 2 Hours, Plasma'] },
    ]);
    console.log('Reception result entry shows Hb and both fasting/PP fields together.');
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
