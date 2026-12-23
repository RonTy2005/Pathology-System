const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { getFallbackReportParameters } = require('../src/services/reportSchemaService');

async function main() {
  await app.whenReady();
  const source = fs.readFileSync(path.resolve(__dirname, '../frontend/scripts/common.js'));
  const params = getFallbackReportParameters({ name: 'Urine RE' }).map(field => ({ parameter_name: field.parameterName, unit: field.unit, normal_range: field.normalRange, entry_mode: field.entryMode }));
  const server = http.createServer((req, res) => {
    if (req.url === '/common.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(source); }
    res.setHeader('Content-Type', 'text/html');
    res.end('<style>.result-parameter[hidden]{display:none!important}</style><form><div id="holder"></div></form><script src="/common.js"></script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const win = new BrowserWindow({ show: false });
  try {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
    const state = await win.webContents.executeJavaScript(`(() => {
      const test = { name: 'Urine RE', parameters: ${JSON.stringify(params)} };
      const holder = document.querySelector('#holder');
      const render = saved => { holder.innerHTML = prepareResultEntryParameters(test, saved).map(p => renderResultParameterField(p, saved)).join(''); };
      render([]);
      const visible = [...holder.querySelectorAll('[data-parameter-row]')].filter(row => !row.hidden).map(row => row.dataset.parameterName);
      const hidden = [...holder.querySelectorAll('[data-parameter-row]')].filter(row => row.hidden).map(row => row.dataset.parameterName);
      const old = [{parameter_name:'Comments / Limitations',value:'Previously recorded observation'}, {parameter_name:'Bacteria',value:'',include_in_report:0}];
      render(old);
      const saved = [...holder.querySelectorAll('[data-parameter-row]')].find(row => row.dataset.parameterName === 'Comments / Limitations');
      const blank = [...holder.querySelectorAll('[data-parameter-row]')].find(row => row.dataset.parameterName === 'Bacteria');
      const state = {visible,hidden,oldValue:saved.querySelector('input:not([type=checkbox]),textarea').value,oldVisible:!saved.hidden,blankHidden:blank.hidden,blankIncluded:blank.querySelector('[data-include-in-report]').checked,totalRows:holder.querySelectorAll('[data-parameter-row]').length};
      const cbc = { name: 'CBC (Complete Blood Count)', parameters: ['PCV (Packed Cell Volume)', 'Monocytes', 'Hb(Haemoglobin)', 'Leukocytes', 'Erythrocytes', 'Platelet Count', 'ESR, 1st hour (Westergren method)'].map(parameter_name => ({ parameter_name })) };
      holder.innerHTML = prepareResultEntryParameters(cbc, []).map(p => renderResultParameterField(p, [])).join('');
      state.cbcRows = [...holder.querySelectorAll('[data-parameter-row]')].map(row => row.dataset.parameterName);
      state.cbcSections = [...holder.querySelectorAll('.result-section-heading')].map(heading => heading.textContent);
      return state;
    })()`);
    assert.equal(state.visible.length, 22);
    assert.deepEqual(state.visible.slice(-3), ['Crystals', 'Micro Organism', 'Other Microscopic Findings']);
    for (const name of ['Specimen / Collection Type', 'Bacteria', 'Yeast / Fungal Elements', 'Comments / Limitations']) assert.ok(state.hidden.includes(name));
    assert.equal(state.oldValue, 'Previously recorded observation');
    assert.equal(state.oldVisible, true, 'previously entered optional results remain visible');
    assert.equal(state.blankHidden, true);
    assert.equal(state.blankIncluded, false, 'hidden rows retain their saved inclusion setting');
    assert.equal(state.totalRows, params.length, 'hidden catalogue rows remain in the form when results are saved');
    assert.deepEqual(state.cbcRows, ['Hb(Haemoglobin)', 'Erythrocytes', 'Leukocytes', 'Monocytes', 'PCV (Packed Cell Volume)', 'Platelet Count', 'ESR, 1st hour (Westergren method)']);
    assert.deepEqual(state.cbcSections, ['TOTAL COUNT', 'DIFFERENTIAL COUNT', 'RED BLOOD CELL INDICES', 'PLATELET COUNT', 'ESR (ERYTHROCYTE SEDIMENTATION RATE)']);
    console.log('Urine entry shows the 22 sample fields and preserves previously saved optional values.');
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
