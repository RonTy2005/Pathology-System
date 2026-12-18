const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function createHarness() {
  const source = fs.readFileSync(require('node:path').join(__dirname, '../frontend/scripts/common.js'), 'utf8');
  const code = source.slice(source.indexOf('function openHtmlReport('), source.indexOf('function openHtmlBill('));
  const events = {}, windowEvents = {}, elements = [];
  const classes = new Set(['report-read-only']);
  const document = {
    open() {}, write() {}, close() {},
    createElement(tag) { const item = { tag, addEventListener(name, fn) { this[name] = fn; } }; elements.push(item); return item; },
    head: { appendChild() {} }, body: { appendChild() {}, classList:{remove:name=>classes.delete(name), add:name=>classes.add(name), contains:name=>classes.has(name)} },
    addEventListener(name, fn) { events[name] = fn; },
  };
  const popup = { document, closed:false, focus() {}, close() { this.closed = true; }, alert(message) { this.error = message; },
    addEventListener(name, fn) { windowEvents[name] = fn; },
    print() { this.printed = true; this.printWasReadOnly = classes.has('report-read-only'); windowEvents.afterprint?.(); },
  };
  const window = { open:() => popup, focus() { this.focused = true; } };
  const context = vm.createContext({ window, localStorage:{getItem:()=>'token'}, fetch:async()=>({ok:true,text:async()=>'<html></html>'}), alert() {}, Promise });
  vm.runInContext(code, context);
  return { context, popup, window, events, windowEvents, elements, classes };
}

test('preview printing checks permission then closes and returns to the next button', async () => {
  const h = createHarness();
  let authorized = 0, returned = 0;
  h.context.openHtmlReport(1, false, null, { preparePreviewPrint:async()=>{ authorized++; }, afterPreviewPrint:()=>{ returned++; } });
  await new Promise(resolve => setTimeout(resolve, 0));
  const button = h.elements.find(element => element.tag === 'button');
  assert.equal(button.textContent, 'Print report');
  let prevented = false;
  h.windowEvents.keydown({key:'p', ctrlKey:true, preventDefault(){ prevented = true; }, stopPropagation() {} });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(prevented, true);
  assert.equal(authorized, 1);
  assert.equal(h.popup.printed, true);
  assert.equal(h.popup.printWasReadOnly, false);
  assert.equal(h.popup.closed, true);
  assert.equal(h.window.focused, true);
  assert.equal(returned, 1);
});

test('print rejection keeps the preview open and next report skips completed visits', async () => {
  const h = createHarness();
  h.context.openHtmlReport(1, false, null, { preparePreviewPrint:async()=>{ throw new Error('No print access'); } });
  await new Promise(resolve => setTimeout(resolve, 0));
  h.elements.find(element => element.tag === 'button').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(h.popup.closed, false);
  assert.equal(h.popup.printed, undefined);
  assert.equal(h.classes.has('report-read-only'), true);
  assert.equal(h.popup.error, 'No print access');
  const items = [{dataset:{visitId:'1',visitStatus:'reported'}},{dataset:{visitId:'2',visitStatus:'reported'}},{dataset:{visitId:'3',visitStatus:'registered'}}];
  assert.equal(h.context.findNextPendingResultVisit({querySelectorAll:()=>items}, '1'), items[2]);
  assert.equal(h.context.findNextPendingResultVisit({querySelectorAll:()=>items.slice(0,2)}, '1'), null);
});

test('Enter prints from the preview and a viewer without print permission gets no print button', async () => {
  const h = createHarness();
  h.context.openHtmlReport(1, false, null, { preparePreviewPrint:async()=>{} });
  await new Promise(resolve => setTimeout(resolve, 0));
  let prevented = false;
  h.windowEvents.keydown({key:'Enter', target:{closest:()=>null}, preventDefault(){ prevented = true; }, stopPropagation() {} });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(prevented, true);
  assert.equal(h.popup.printed, true);
  const noPrint = createHarness();
  noPrint.context.openHtmlReport(1, false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(noPrint.elements.some(element => element.tag === 'button'), false);
});
