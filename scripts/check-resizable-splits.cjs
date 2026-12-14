const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const root = path.resolve(__dirname, '../frontend');
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<link rel="stylesheet" href="/styles/app.css"><section id="test" class="two-column technician-layout"><article>Left</article><article>Right</article></section><script src="/scripts/common.js"></script>');
      return;
    }
    const file = path.resolve(root, `.${pathname}`);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.setHeader('Content-Type', pathname.endsWith('.js') ? 'application/javascript' : 'text/css');
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const win = new BrowserWindow({ show: false, width: 1200, height: 700 });
  try {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
    const rect = await win.webContents.executeJavaScript(`(() => { const d=document.querySelector('.split-divider').getBoundingClientRect(); return {x:Math.round(d.x+d.width/2),y:Math.round(d.y+d.height/2),left:document.querySelector('#test article').getBoundingClientRect().width,height:d.height}; })()`);
    await win.webContents.executeJavaScript(`(() => {
      const d = document.querySelector('.split-divider'); let captured = false;
      d.setPointerCapture = () => { captured = true; };
      d.hasPointerCapture = () => captured;
      d.releasePointerCapture = () => { captured = false; };
      for (const [type,x] of [['pointerdown',${rect.x}],['pointermove',${rect.x + 100}],['pointerup',${rect.x + 100}]])
        d.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, clientX: x, bubbles: true }));
    })()`);
    const dragged = await win.webContents.executeJavaScript(`new Promise(resolve => setTimeout(() => resolve(document.querySelector('#test article').getBoundingClientRect().width), 50))`);
    assert.ok(dragged > rect.left + 75, `Dragging should expand the left section: ${rect.left} to ${dragged}`);
    await win.reload();
    const restored = await win.webContents.executeJavaScript(`document.querySelector('#test article').getBoundingClientRect().width`);
    assert.ok(Math.abs(restored - dragged) < 3, 'The chosen width should be restored');
    const keyboard = await win.webContents.executeJavaScript(`(() => { const d=document.querySelector('.split-divider');d.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));return document.querySelector('#test article').getBoundingClientRect().width; })()`);
    assert.ok(keyboard < restored - 10, 'Arrow keys should resize the divider');
    const defaults = await win.webContents.executeJavaScript(`(() => {
      const holder=document.createElement('div'); document.body.append(holder);
      const parameters=[{parameter_name:'Hb',default_result:'14.5'}, {parameter_name:'WBC',default_result:'7000'}, {parameter_name:'Calc',entry_mode:'calculated',default_result:'8'}];
      holder.innerHTML=parameters.map(p=>renderResultParameterField(p, p.parameter_name==='WBC'?[{parameter_name:'WBC',value:'9000'}]:[])).join('');
      attachParameterCalculations(holder); attachResultDefaults(holder,parameters,true);
      holder.previousElementSibling.previousElementSibling.click();
      const rows=holder.querySelectorAll('[data-parameter-row]');
      const result={values:Array.from(rows,r=>r.querySelector('input')?.value),marks:holder.querySelectorAll('.result-template-note').length,notice:holder.previousElementSibling.textContent};
      rows[0].querySelector('input').dispatchEvent(new Event('input',{bubbles:true}));
      result.marksAfterEdit=holder.querySelectorAll('.result-template-note').length;
      return result;
    })()`);
    assert.deepEqual(defaults.values, ['14.5','9000','']);
    assert.equal(defaults.marks, 1);
    assert.equal(defaults.marksAfterEdit, 0);
    assert.match(defaults.notice, /Verify/);
    const addition = await win.webContents.executeJavaScript(`(() => {
      const form=document.createElement('form');document.body.append(form);
      form.innerHTML=renderResultAdditionalText({id:123},false);attachResultAdditionalText(form);
      form.querySelector('[data-additional-text-toggle]').click();
      form.querySelector('[data-additional-mode="test"]').click();
      const table=form.querySelector('[data-additional-test-table]');
      const visibleWithRow=!table.hidden;
      form.querySelector('[data-additional-test-row-add]').click();
      form.querySelector('[data-remove-additional-test-row]').click();
      const visibleWithOne=!table.hidden;
      form.querySelector('[data-remove-additional-test-row]').click();
      const hiddenAfterLast=table.hidden;
      form.querySelector('[data-additional-test-row-add]').click();
      return {visibleWithRow,visibleWithOne,hiddenAfterLast,visibleAgain:!table.hidden,rows:form.querySelectorAll('[data-additional-test-row]').length};
    })()`);
    assert.deepEqual(addition, {visibleWithRow:true,visibleWithOne:true,hiddenAfterLast:true,visibleAgain:true,rows:1});
    win.setSize(800, 700);
    const stacked = await win.webContents.executeJavaScript(`new Promise(resolve => setTimeout(() => resolve({hidden:document.querySelector('.split-divider').hidden,width:innerWidth,grid:getComputedStyle(document.querySelector('#test')).gridTemplateColumns}),300))`);
    assert.equal(stacked.hidden, true, `The divider should hide when sections stack: ${JSON.stringify(stacked)}`);
    console.log('Resizable split dragging, persistence, keyboard and narrow layout passed.');
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
