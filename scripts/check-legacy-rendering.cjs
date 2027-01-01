const { app, BrowserWindow, ipcMain } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function checkLightweightMode(url) {
  const win = new BrowserWindow({
    show: false, width: 1100, height: 700,
    webPreferences: { preload: path.resolve(__dirname, '../desktop/preload.js'), backgroundThrottling: false },
  });
  const evaluate = script => win.webContents.executeJavaScript(script);
  ipcMain.handle('lab-lms:connection-status', () => ({ connected: true }));
  try {
    await win.loadURL(url);
    await evaluate(`
      const list = document.getElementById('testList');
      const rows = Array.from({length:305}, (_, i) => i);
      const card = n => '<div class="list-item" style="height:40px">' + n + '</div>';
      const count = () => list.querySelectorAll('.list-item').length;
      const draft = document.querySelector('input');
      draft.value = 'Unfinished registration';
      const isLight = doc => doc.documentElement.classList.contains('labshield-lightweight');
      const framesLight = () => [...document.querySelectorAll('iframe')].every(frame => isLight(frame.contentDocument));
      renderCatalogueList(list, rows, card);
      count()
    `).then(count => assert.equal(count, 305));
    win.webContents.send('lab-lms:lightweight-mode', true);
    assert.deepEqual(await evaluate(`
      renderCatalogueList(list, rows, card);
      [count(), isLight(document), framesLight(), getComputedStyle(document.querySelector('.panel')).boxShadow, draft.value]
    `), [40, true, true, 'none', 'Unfinished registration']);
    assert.equal(await evaluate(`new Promise(resolve => {
      const frame = document.createElement('iframe');
      frame.onload = () => resolve(isLight(frame.contentDocument));
      frame.srcdoc = '<p>Another workspace</p>';
      document.body.append(frame);
    })`), true);
    assert.equal(await evaluate(`new Promise(resolve => {
      list.scrollTop = list.scrollHeight;
      const until = performance.now() + 1800;
      const check = () => count() > 40 || performance.now() >= until ? resolve(count()) : setTimeout(check, 20);
      check();
    })`), 80);
    assert.equal(await evaluate(`
      const oldMore = list.querySelector('button');
      renderCatalogueList(list, [rows[304]], card);
      oldMore.click();
      list.textContent
    `), '304');
    win.webContents.send('lab-lms:lightweight-mode', false);
    assert.deepEqual(await evaluate(`
      renderCatalogueList(list, rows, card);
      [count(), isLight(document), framesLight(), draft.value]
    `), [305, false, false, 'Unfinished registration']);
    console.log('Lightweight mode, embedded workspaces, draft retention and incremental scrolling passed.');
  } finally {
    ipcMain.removeHandler('lab-lms:connection-status');
    win.destroy();
  }
}

async function main() {
  await app.whenReady();
  const root = path.resolve(__dirname, '../frontend');
  const server = http.createServer((req, res) => {
    if (req.url === '/?light') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`<!doctype html><link rel="stylesheet" href="/styles/app.css">
        <div class="app-shell"><div class="panel"><input><div class="list" id="testList" style="height:200px;overflow:auto"></div>
        <iframe srcdoc="<p>Workspace</p>"></iframe></div></div><script src="/scripts/common.js"></script>`);
    }
    if (req.url === '/' || req.url === '/?modern') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<link rel="stylesheet" href="/styles/app.css"><script>window.repaintCount=0;window.labLmsDesktop={legacyWindows:!location.search,requestRepaint:()=>window.repaintCount++}</script><div class="app-shell"><div class="panel" id="pane"><div id="nested" style="height:60px;overflow:auto"><div style="height:1000px">Long list</div></div><button class="list-item is-selected-result-visit">Selected</button></div></div><script src="/scripts/common.js"></script>');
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
      nested.dispatchEvent(new Event('scroll'));
      setTimeout(() => nested.dispatchEvent(new Event('scroll')), 100);
      setTimeout(() => { window.duringScrollCount = repaintCount; }, 200);
      setTimeout(() => resolve({count:repaintCount,during:window.duringScrollCount,legacy:document.documentElement.classList.contains('labshield-legacy-windows'), panel:getComputedStyle(document.querySelector('#pane')).backgroundColor, selection:getComputedStyle(document.querySelector('.is-selected-result-visit')).backgroundColor}), 550);
    })`);
    assert.equal(state.legacy, true);
    assert.equal(state.during, 0, 'Scrolling should not trigger a repaint before it stops');
    assert.equal(state.count, 1, 'Legacy nested scrolling should request one repaint after it stops');
    assert.equal(state.panel, 'rgb(255, 255, 255)');
    assert.notEqual(state.selection, state.panel, 'Selected patients must remain distinguishable');
    await win.loadURL(`http://127.0.0.1:${server.address().port}/?modern`);
    const modernCount = await win.webContents.executeJavaScript(`new Promise(resolve => {
      repaintCount=0; document.querySelector('#nested').dispatchEvent(new Event('scroll'));
      setTimeout(() => resolve(repaintCount), 550);
    })`);
    assert.equal(modernCount, 0, 'Modern Windows should not request legacy scroll repaints');
    console.log('Legacy workspace styling and nested scroll repaint passed.');
    await checkLightweightMode(`http://127.0.0.1:${server.address().port}/?light`);
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
