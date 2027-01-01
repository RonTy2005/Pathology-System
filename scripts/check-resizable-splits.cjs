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
      res.end('<link rel="stylesheet" href="/styles/app.css"><section id="test" class="two-column technician-layout"><article>Left</article><article>Right</article></section><section id="new-visit" class="workflow-grid" data-resizable-split hidden><article>Patient details</article><article>Recent visits</article></section><script src="/scripts/common.js"></script>');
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
    const registrationSplit = await win.webContents.executeJavaScript(`new Promise(resolve => {
      const section = document.querySelector('#new-visit'); section.hidden = false;
      setTimeout(() => {
        const divider = section.querySelector('.split-divider');
        const before = section.querySelector('article').getBoundingClientRect().width;
        const visible = !divider.hidden;
        divider.dispatchEvent(new KeyboardEvent('keydown', { key:'ArrowRight', bubbles:true }));
        resolve({ visible, before, after: section.querySelector('article').getBoundingClientRect().width });
      }, 100);
    })`);
    assert.equal(registrationSplit.visible, true, 'New Patient divider should appear when the section opens');
    assert.ok(registrationSplit.after > registrationSplit.before + 10, `New Patient sections should resize: ${JSON.stringify(registrationSplit)}`);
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
      const hiddenAfterLast=!form.contains(table);
      form.querySelector('[data-additional-text-toggle]').click();
      form.querySelector('[data-additional-mode="test"]').click();
      return {visibleWithRow,visibleWithOne,hiddenAfterLast,visibleAgain:!!form.querySelector('[data-additional-test-table]'),rows:form.querySelectorAll('[data-additional-test-row]').length};
    })()`);
    assert.deepEqual(addition, {visibleWithRow:true,visibleWithOne:true,hiddenAfterLast:true,visibleAgain:true,rows:1});
    const boldText = await win.webContents.executeJavaScript(`(() => {
      const form=document.createElement('form'); document.body.append(form);
      form.innerHTML=renderResultAdditionalText({id:124},false);attachResultAdditionalText(form);
      form.querySelector('[data-additional-text-toggle]').click();form.querySelector('[data-additional-mode="text"]').click();
      const editor=form.querySelector('[data-additional-rich-editor]');editor.textContent='Normal important end';editor.focus();
      const range=document.createRange();range.setStart(editor.firstChild,7);range.setEnd(editor.firstChild,16);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
      editor.dispatchEvent(new KeyboardEvent('keydown',{key:'b',ctrlKey:true,bubbles:true,cancelable:true}));
      const saved=form.querySelector('[data-additional-report-text]').value;
      return {bold:!!editor.querySelector('b,strong'), saved, restored:renderAdditionalRichText(saved)};
    })()`);
    assert.equal(boldText.bold, true, 'Ctrl+B should bold selected text');
    assert.match(boldText.restored, /<strong>important<\/strong>/);
    const additions = await win.webContents.executeJavaScript(`(() => {
      const visit={id:55};
      const test={name:'CBC',parameters:['Neutrophils','Basophils','MCV'].map(parameter_name=>({parameter_name}))};
      const form=document.createElement('form');
      form.innerHTML=renderResultEntryFields(test,[],{},visit,false)+renderResultAdditionalText(visit);
      document.body.append(form);
      attachResultAdditionalText(form);
      const panel=form.querySelector('[data-addition-position="differential"]');
      const after=panel.nextElementSibling.textContent;
      panel.querySelector('button').click();
      panel.querySelector('[data-additional-mode="test"]').click();
      panel.querySelector('[data-additional-investigation]').value='Extra test';
      panel.querySelector('[data-additional-text-toggle]').click();
      panel.querySelector('[data-additional-mode="text"]').click();
      const editor=panel.querySelector('[data-additional-rich-editor]');
      editor.innerText='DLC text';editor.dispatchEvent(new Event('input'));
      const payload=reportAdditionPayload(form);
      form.remove();
      return {after,payload};
    })()`);
    assert.equal(additions.after,'RED BLOOD CELL INDICES');
    assert.equal(additions.payload.differentialAddition.rows[0].investigation,'Extra test');
    assert.equal(additions.payload.differentialAddition.text,'DLC text');
    assert.equal(additions.payload.additionalReportRows.length,0);
    assert.equal(additions.payload.additionalReportText,'');
    const mixed = await win.webContents.executeJavaScript(`(() => {
      const form = document.createElement('form');
      document.body.append(form);
      function load(data, locked=false) {
        form.innerHTML=renderResultAdditionalText({id:125,...data},locked);
        attachResultAdditionalText(form);
      }
      load({});
      const add=(mode,value)=>{
        const toggle=form.querySelector('[data-additional-text-toggle]');
        toggle.click();
        const choice=form.querySelector('[data-additional-mode="'+mode+'"]');
        if(!choice.offsetWidth) throw new Error('Missing visible '+mode+' choice');
        choice.click();
        const block=form.querySelector('[data-additional-blocks]').lastElementChild;
        if(toggle.getBoundingClientRect().top < block.getBoundingClientRect().bottom) throw new Error('Plus must follow the new entry');
        if(mode==='text'){
          const editor=block.querySelector('[data-additional-rich-editor]');
          editor.textContent=value;
          editor.dispatchEvent(new Event('input'));
        } else block.querySelector('[data-additional-investigation]').value=value;
        return block;
      };
      add('text','Opening text');
      const first=add('test','First test');
      first.querySelector('[data-additional-test-row-add]').click();
      first.querySelectorAll('[data-additional-investigation]')[1].value='Second test';
      add('text','Between tests');
      add('test','Third test');
      add('text','Last note');
      const original=reportAdditionPayload(form);
      const edited=reportAdditionsChanged(form);
      markAdditionalReportDataSaved(form);
      const saved=!reportAdditionsChanged(form);
      const data={additional_report_blocks_json:JSON.stringify(original.additionalReportBlocks)};
      load(data);
      const restored=JSON.stringify(reportAdditionPayload(form))===JSON.stringify(original) && !reportAdditionsChanged(form);
      const visible=[...form.querySelectorAll('[data-additional-block]')].every(el=>el.offsetHeight>0);
      form.querySelectorAll('[data-remove-additional-text]')[1].click();
      form.querySelectorAll('[data-remove-additional-test-row]')[2].click();
      const removed=reportAdditionsChanged(form);
      const after=reportAdditionPayload(form);
      load(data,true);
      const locked=!form.querySelector('button:enabled,input:enabled,[contenteditable="true"]');
      form.remove();
      return {original,edited,saved,restored,visible,removed,after,locked};
    })()`);
    const summarize = blocks => blocks.map(b=>b.text || b.rows.map(r=>r.investigation));
    assert.deepEqual(summarize(mixed.original.additionalReportBlocks), ['Opening text',['First test','Second test'],'Between tests',['Third test'],'Last note']);
    assert.deepEqual(summarize(mixed.after.additionalReportBlocks), ['Opening text',['First test','Second test'],'Last note']);
    for (const flag of ['edited','saved','restored','visible','removed','locked']) assert.ok(mixed[flag],flag);
    const reused = await win.webContents.executeJavaScript(`(async () => {
      const form = document.createElement('form');
      document.body.append(form);
      form.innerHTML = renderResultAdditionalText({
        id:126, additional_report_text:'Old note', additional_report_rows_json:JSON.stringify([{investigation:'Old test'}])
      });
      const panel = form.querySelector('[data-addition-position]');
      const request = API.request;
      const requested = [];
      API.request = async url => {
        requested.push(url);
        return {
          textSuggestions:['Saved phrase'],
          rowSuggestions:[{investigation:'Saved test',result:'42',referenceValue:'10-50',unit:'U'}]
        };
      };
      form.dataset.testId = 126;
      attachResultAdditionalText(form);
      if (requested.length) throw Error('Fetched templates before opening an additional field');
      for (const mode of ['text','test']) {
        panel.querySelector('[data-additional-text-toggle]').click();
        panel.querySelector('[data-additional-mode="'+mode+'"]').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const block = panel.querySelector('[data-additional-blocks]').lastElementChild;
        const suggestion = block.querySelector('[data-additional-template]');
        if (!suggestion) throw new Error('Missing '+mode+' suggestion. Active '+document.activeElement.outerHTML.slice(0,120));
        suggestion.focus();
        suggestion.click();
      }
      API.request = request;
      if (requested.join() !== '/api/visits/test-addition-suggestions/126') throw Error('Expected one shared template request');
      const blocks = reportAdditionPayload(form).additionalReportBlocks;
      form.remove();
      return blocks;
    })()`);
    assert.deepEqual(summarize(reused), [['Old test'],'Old note','Saved phrase',['Saved test']]);
    assert.deepEqual(reused[3].rows[0], {investigation:'Saved test',result:'42',referenceValue:'10-50',unit:'U'});
    const registrationFlow = await win.webContents.executeJavaScript(`(() => {
      const form=document.createElement('form');form.innerHTML='<input id="patientName"><input id="patientPhone"><input id="patientAge" type="number"><select id="patientGender"><option>Male</option><option>Female</option></select><input id="registrationTime"><select id="sampleSource"><option>lab</option></select><select id="associateSelectNew" disabled></select><input id="doctorSearch"><input id="testSearch"><div hidden><input id="outsideTestName"><input id="outsideTestPrice"><input id="outsideLabName"><button type="button" id="addOutsideTestBtn">Add</button></div><input type="number" id="discount"><input type="number" id="amountPaid"><select id="paymentMode"><option>Cash</option></select><button type="submit">Generate bill</button>';document.body.append(form);bindNewVisitEnterNavigation(form);
      const enter=id=>{const field=form.querySelector(id);field.focus();const event=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});field.dispatchEvent(event);return document.activeElement.id || document.activeElement.textContent};
      const age=enter('#patientAge'),gender=enter('#patientGender'),source=enter('#sampleSource'),doctor=enter('#doctorSearch'),test=enter('#testSearch'),discount=enter('#discount'),paid=enter('#amountPaid'),mode=enter('#paymentMode');
      const genderField=form.querySelector('#patientGender');const arrow=new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true});genderField.dispatchEvent(arrow);
      form.remove();return {age,gender,source,doctor,test,discount,paid,mode,arrowPrevented:arrow.defaultPrevented};
    })()`);
    assert.deepEqual(registrationFlow,{age:'patientGender',gender:'registrationTime',source:'doctorSearch',doctor:'testSearch',test:'discount',discount:'amountPaid',paid:'paymentMode',mode:'Generate bill',arrowPrevented:false});
    const reportDates = await win.webContents.executeJavaScript(`(() => {
      const holder=document.createElement('div');document.body.append(holder);
      const registered='2020-01-02T03:00:00.000Z';renderReportDateControls(holder,null,true,{created_at:registered});
      const received=holder.querySelector('[data-report-received]'),reported=holder.querySelector('[data-report-reported]');
      const defaults={received:received.value,expectedReceived:reportDateInputValue(registered),reported:reported.value,expectedReported:reportDateInputValue(new Date()),unchanged:getReportDisplayDateValues(holder)};
      reported.value='2020-02-03T08:30';const edited=getReportDisplayDateValues(holder);
      const snapshot={receivedAt:received.value,reportedAt:reported.value};refreshFinalizedReportDates(holder,{display_received_at:null,display_reported_at:edited.reportedAt,finalized_at:'2026-01-01 10:00:00'},snapshot);
      const result={defaults,edited,expectedEdited:new Date('2020-02-03T08:30').toISOString(),afterSave:getReportDisplayDateValues(holder)};holder.remove();return result;
    })()`);
    assert.equal(reportDates.defaults.received,reportDates.defaults.expectedReceived);
    assert.equal(reportDates.defaults.reported,reportDates.defaults.expectedReported);
    assert.deepEqual(reportDates.defaults.unchanged,{});
    assert.deepEqual(reportDates.edited,{reportedAt:reportDates.expectedEdited});
    assert.deepEqual(reportDates.afterSave,{});
    const keyboardFlow = await win.webContents.executeJavaScript(`(() => {
      const section=document.createElement('section');section.innerHTML='<div id="forms"><form data-result-form><label data-parameter-row><input value="A"></label><label data-parameter-row><input value="B"></label><button type="submit">Save</button></form><form data-result-form><label data-parameter-row><input value="C"></label><button type="submit">Save</button></form></div><button id="finish">Finalize</button>';document.body.append(section);
      const forms=Array.from(section.querySelectorAll('form')),finish=section.querySelector('#finish');let saves=0;
      forms.forEach(form=>{form.dataset.keyboardSavedSnapshot=resultFormSnapshot(form);attachResultEntryKeyboardNavigation(form.querySelector('[data-parameter-row]'));form.addEventListener('submit',event=>{event.preventDefault();saves++;markResultFormKeyboardSaved(form);if(form.dataset.keyboardSaveRequested==='true'){delete form.dataset.keyboardSaveRequested;focusNextResultAfterSave(form,section.querySelector('#forms'),finish)}})});
      const enter=element=>element.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
      const [a,b]=forms[0].querySelectorAll('input');a.focus();enter(a);const firstAdvance=document.activeElement===b;
      enter(b);const focusSave=document.activeElement===forms[0].querySelector('button')&&saves===0;
      const save1=forms[0].querySelector('button');enter(save1);forms[0].requestSubmit(save1);
      const nextForm=document.activeElement===forms[1].querySelector('input')&&saves===1;
      const c=forms[1].querySelector('input');enter(c);const save2=forms[1].querySelector('button');enter(save2);forms[1].requestSubmit(save2);
      const focusFinalize=document.activeElement===finish&&saves===2;
      forms[0].querySelector('input').value='Unsaved edit';finish.blur();focusNextResultAfterSave(forms[1],section.querySelector('#forms'),finish);
      const protectsEdits=document.activeElement===forms[0].querySelector('input');
      finish.disabled=true;markResultFormKeyboardSaved(forms[0]);document.activeElement.blur();focusNextResultAfterSave(forms[1],section.querySelector('#forms'),finish);
      return {firstAdvance,focusSave,nextForm,focusFinalize,protectsEdits,disabledNotFocused:document.activeElement!==finish};
    })()`);
    assert.deepEqual(keyboardFlow,{firstAdvance:true,focusSave:true,nextForm:true,focusFinalize:true,protectsEdits:true,disabledNotFocused:true});
    const previewFlow = await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
      const originalOpen=window.open,originalFetch=window.fetch; const frame=document.createElement('iframe');document.body.append(frame);
      let calls=0;const sequence=[];window.open=()=>frame.contentWindow;window.fetch=async()=>{sequence.push('fetch');return {ok:true,text:async()=>'<html><body><button>Download</button><p>Report</p></body></html>'}};
      openHtmlReport(123,false,null,{beforeLoad:async()=>{await new Promise(r=>setTimeout(r,10));sequence.push('saved')},onEnterPrint:async()=>{calls++}});
      setTimeout(()=>{try{const doc=frame.contentDocument;doc.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
        doc.querySelector('button').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
        doc.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',repeat:true,bubbles:true,cancelable:true}));
        setTimeout(()=>{window.open=originalOpen;window.fetch=originalFetch;frame.remove();resolve({calls,sequence})},20);
      }catch(e){reject(e)}},60);
    })`);
    assert.deepEqual(previewFlow,{calls:1,sequence:['saved','fetch']}, 'Pending changes save before fetching the preview, and Enter prints once');
    win.setSize(800, 700);
    const stacked = await win.webContents.executeJavaScript(`new Promise(resolve => setTimeout(() => resolve({hidden:document.querySelector('.split-divider').hidden,width:innerWidth,grid:getComputedStyle(document.querySelector('#test')).gridTemplateColumns}),300))`);
    assert.equal(stacked.hidden, true, `The divider should hide when sections stack: ${JSON.stringify(stacked)}`);
    console.log('Resizable split dragging, persistence, keyboard and narrow layout passed.');
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
