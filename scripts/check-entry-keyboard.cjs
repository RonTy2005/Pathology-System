const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const source = fs.readFileSync(path.join(__dirname, '../frontend/scripts/common.js'), 'utf8');
  const start = source.indexOf('function bindEntryFieldKeyboardNavigation(');
  const end = source.indexOf('\nbindEntryFieldKeyboardNavigation();', start);
  assert.ok(start >= 0 && end > start);
  const win = new BrowserWindow({show:false});
  try {
    await win.loadURL('data:text/html,<article><form id="registration"><input id="first"><select id="second"><option>A</option></select><input id="third"><textarea id="notes"></textarea><button id="save" type="button">Save</button></form></article><article><div id="resultsVisitDetails"><form data-result-form><div data-parameter-row><input id="result1"></div></form><form data-result-form><div data-parameter-row><input id="result2"></div></form></div></article>');
    const result = await win.webContents.executeJavaScript(`
      ${source.slice(start, end)}
      bindEntryFieldKeyboardNavigation();
      function key(id, name, extra = {}) {
        document.getElementById(id).focus();
        const event = new KeyboardEvent('keydown', {key:name, bubbles:true, cancelable:true, ...extra});
        document.getElementById(id).dispatchEvent(event);
        return {active:document.activeElement.id, prevented:event.defaultPrevented};
      }
      const forward = key('first', 'Enter');
      const backward = key('third', 'Tab');
      const fromButton = key('save', 'Tab');
      const crossCards = key('result2', 'Tab');
      const lineBreak = key('notes', 'Enter');
      const shiftTab = key('third', 'Tab', {shiftKey:true});
      const details = document.getElementById('resultsVisitDetails');
      armNextReportEntry(details);
      const selected = document.activeElement.id;
      const nextEnter = new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true});
      details.dispatchEvent(nextEnter);
      ({forward, backward, fromButton, crossCards, lineBreak, shiftTab, selected, start:document.activeElement.id, startPrevented:nextEnter.defaultPrevented});
    `);
    assert.deepEqual(result.forward, {active:'second', prevented:true});
    assert.deepEqual(result.backward, {active:'second', prevented:true});
    assert.deepEqual(result.fromButton, {active:'notes', prevented:true});
    assert.deepEqual(result.crossCards, {active:'result1', prevented:true});
    assert.deepEqual(result.lineBreak, {active:'notes', prevented:false});
    assert.deepEqual(result.shiftTab, {active:'third', prevented:false});
    assert.equal(result.selected, 'resultsVisitDetails');
    assert.equal(result.start, 'result1');
    assert.equal(result.startPrevented, true);
    console.log('Entry navigation and next-patient keyboard flow passed.');
  } finally { win.destroy(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
