const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const root = path.resolve(__dirname, '../frontend');
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<link rel="stylesheet" href="/styles/app.css"><script>window.repaintCount=0;window.labLmsDesktop={legacyWindows:true,requestRepaint:()=>window.repaintCount++}</script><div class="app-shell"><div class="panel" id="pane"><div id="nested" style="height:60px;overflow:auto"><div style="height:1000px">Long list</div></div><button class="list-item is-selected-result-visit">Selected</button></div></div><script src="/scripts/common.js"></script>');
    }
    const file = path.resolve(root, '.' + req.url);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'text/css');
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const win = new BrowserWindow({ show: false, width: 1100, height: 700 });
  try {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
    const state = await win.webContents.executeJavaScript(`new Promise(resolve => {
      repaintCount=0; const nested=document.querySelector('#nested');
      nested.dispatchEvent(new Event('scroll')); nested.dispatchEvent(new Event('scroll'));
      setTimeout(() => resolve({count:repaintCount,legacy:document.documentElement.classList.contains('labshield-legacy-windows'), panel:getComputedStyle(document.querySelector('#pane')).backgroundColor, selection:getComputedStyle(document.querySelector('.is-selected-result-visit')).backgroundColor}), 500);
    })`);
    assert.equal(state.legacy, true);
    assert.ok(state.count >= 1 && state.count <= 2, `Nested scrolling should request a limited repaint: ${state.count}`);
    assert.equal(state.panel, 'rgb(255, 255, 255)');
    assert.notEqual(state.selection, state.panel, 'Selected patients must remain distinguishable');
    console.log('Legacy workspace styling and nested scroll repaint passed.');
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
