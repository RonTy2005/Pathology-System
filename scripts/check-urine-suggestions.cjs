const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const source = fs.readFileSync(path.resolve(__dirname, '../frontend/scripts/common.js'));
  const server = http.createServer((req, res) => {
    if (req.url === '/common.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(source); }
    if (req.url === '/api/visits/urine-result-suggestions/1') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ suggestions: { colour: ['Light straw', 'Yellow'], appearanceclarity: ['Clear'], reaction: ['Acidic'] } }));
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<form data-result-form><div id="holder"><div data-parameter-row data-parameter-name="Colour"><input></div><div data-parameter-row data-parameter-name="Appearance / Clarity"><input></div></div></form><script src="/common.js"></script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const win = new BrowserWindow({ show: false, width: 900, height: 700 });
  try {
    for (const name of ['Urine RE', 'Stool RE', 'Pus RE']) {
      const test = { id: 1, name };
      const { getFallbackReportParameters } = require('../src/services/reportSchemaService');
      const { orderResultEntryParameters } = require('../src/utils/reportFormatter');
      test.parameters = orderResultEntryParameters({ name, parameters: getFallbackReportParameters(test)
        .map(p => ({ parameter_name: p.parameterName })) });
      await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
      const result = await win.webContents.executeJavaScript(`new Promise(resolve => {
        const holder = document.querySelector('#holder');
        attachUrineResultSuggestions(holder, ${JSON.stringify(test)}, true);
        setTimeout(() => {
          const fields = holder.querySelectorAll('input');
          fields[0].focus(); fields[0].dispatchEvent(new Event('focus'));
          const options = [...holder.querySelectorAll('[data-parameter-row]')][0].querySelectorAll('button');
          const shown = [...options].map(x => x.textContent);
          fields[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
          fields[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          const selected = fields[0].value;
          fields[1].focus(); fields[1].dispatchEvent(new Event('focus'));
          const other = [...holder.querySelectorAll('[data-parameter-row]')][1];
          resolve({shown, selected, other:[...other.querySelectorAll('button')].map(x => x.textContent), unchanged:fields[1].value});
        }, 400);
      })`);
      assert.deepEqual(result.shown, ['Light straw', 'Yellow']);
      assert.equal(result.selected, 'Light straw');
      assert.deepEqual(result.other, ['Clear']);
      assert.equal(result.unchanged, '', 'suggestions must not fill an unselected result');
      if (name === 'Stool RE') {
        const chemistry = await win.webContents.executeJavaScript(`(async () => {
          const test = ${JSON.stringify(test)};
          const holder = document.querySelector('#holder');
          holder.innerHTML = renderResultEntryFields(test, [], {});
          attachUrineResultSuggestions(holder, test, true);
          await new Promise(resolve => setTimeout(resolve, 400));
          return [...holder.querySelectorAll('[data-parameter-row]')].slice(4, 8).map(row => {
            const input = row.querySelector('input:not([type=checkbox])');
            return [row.dataset.parameterName, input.value, [...(input.list?.options || [])].map(o => o.value),
              !!row.querySelector('.urine-result-suggestions')];
          });
        })()`);
        assert.deepEqual(chemistry, [
          ['Reaction', '', ['Acidic', 'Alkaline'], false], ['OBT', '', ['Positive', 'Negative'], false],
          ['Reducing Substance', '', [], false], ['pH', '', [], false],
        ]);
      }
      console.log(name + ' suggestions support separate fields and keyboard selection.');
    }
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
