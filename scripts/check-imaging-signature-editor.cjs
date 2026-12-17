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
      res.end(`<!doctype html><html><head><link rel="stylesheet" href="/styles/app.css"></head><body data-imaging-department="usg"><section data-imaging-panel="queue"></section><section data-imaging-panel="report-maker"><div id="imagingReportEditor"></div><div id="imagingPendingReports"></div></section>
        <script>window.reportDateInputValue=value=>{if(!value)return '';const d=new Date(value);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16)};window.API={request:async(url,opts)=>{if(opts){window.savedBody=JSON.parse(opts.body);return {report:{status:'draft',reportText:window.savedBody.reportText,selectedReportDoctors:[{name:'Dr Example',signatureDataUrl:'data:image/png;base64,AA=='}]}}}if(url.includes('/pending'))return {studies:[]};return {study:{id:1,visit_id:1,test_name:'USG',patient_name:'Test',modality:'usg',registered_at:'2020-01-01T03:00:00Z'},report:{reportText:'[[LABSHIELD_RICH]]<p>First paragraph</p><p>Second paragraph</p>',status:'draft'},editorHeader:{businessName:'Test',reportHeaderSpaceMm:15,reportFooterSpaceMm:15,letterheadDataUrl:'data:image/png;base64,AA==',defaultReportIncludesLetterhead:true},reportDoctors:[{key:'test-key',name:'Dr Example',signatureDataUrl:'data:image/png;base64,AA=='}],reportOutput:{print:true,download:true}}}};</script>
        <script src="/scripts/imaging-report-content.js"></script><script src="/scripts/imaging-report-maker.js"></script></body></html>`);
      return;
    }
    const file = path.resolve(root, `.${pathname}`);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.setHeader('Content-Type', pathname.endsWith('.js') ? 'application/javascript' : 'text/css');
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const win = new BrowserWindow({show:false,width:1300,height:900});
  try {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
    await win.webContents.executeJavaScript(`window.openImagingTextReport({visit_test_id:1})`);
    const result = await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
      let n=0; function ready(){const checkbox=document.querySelector('[data-imaging-doctor]'); if(!checkbox){if(++n>100)return reject(Error(document.querySelector('#imagingReportEditor').textContent));return setTimeout(ready,20)}
        checkbox.click(); const page=document.querySelector('#imagingWordDocument'), body=document.querySelector('#imagingTextReportBody'), block=body.querySelector('[data-imaging-signature-block]');
        if(!block)return reject(Error('Signature block missing'));
        document.querySelector('#openImagingPrintOptions').click();
        const outputPanel=document.querySelector('[data-ribbon-panel="output"]'), choice=outputPanel.querySelector('[data-imaging-output-letterhead]');
        const printOptions=!outputPanel.hidden&&Boolean(outputPanel.querySelector('[data-imaging-output="print"]'))&&Boolean(outputPanel.querySelector('[data-imaging-output="download"]'));
        choice.value='without';choice.dispatchEvent(new Event('change',{bubbles:true}));
        const hidesLetterhead=page.classList.contains('imaging-hide-letterhead');
        const transfer=new DataTransfer(), first=body.firstElementChild.getBoundingClientRect(), bounds=body.getBoundingClientRect();
        block.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:transfer}));
        body.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer,clientX:bounds.left+10,clientY:first.bottom-1}));
        block.focus(); block.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})); block.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));
        const placed=page.contains(block)&&block.dataset.align==='left'&&body.firstElementChild.textContent.includes('First paragraph')&&block.previousElementSibling?.textContent.includes('First paragraph');
        const received=document.querySelector('#imagingReceivedAt'),reported=document.querySelector('#imagingReportedAt');
        const defaultDates=received.value===reportDateInputValue('2020-01-01T03:00:00Z') && reported.value===reportDateInputValue(new Date());
        received.value='2020-01-02T08:30';reported.value='2020-01-03T09:30';received.dispatchEvent(new Event('change',{bubbles:true}));reported.dispatchEvent(new Event('change',{bubbles:true}));
        const shownDates=page.querySelector('[data-imaging-received-at]').textContent.includes('2020')&&page.querySelector('[data-imaging-reported-at]').textContent.includes('2020');
        document.querySelector('#saveImagingTextDraft').click(); function saved(){if(window.savedBody)resolve({placed,printOptions,hidesLetterhead,defaultDates,shownDates,received:window.savedBody.receivedAt,reported:window.savedBody.reportedAt,expectedReceived:new Date('2020-01-02T08:30').toISOString(),expectedReported:new Date('2020-01-03T09:30').toISOString(),body:window.savedBody.reportText,doctors:window.savedBody.reportDoctorSelections});else if(++n>200)reject(Error('Save did not complete'));else setTimeout(saved,20)}saved();}ready()})`);
    assert.equal(result.placed,true);
    assert.equal(result.printOptions,true);
    assert.equal(result.hidesLetterhead,true);
    assert.equal(result.defaultDates,true);
    assert.equal(result.shownDates,true);
    assert.equal(result.received,result.expectedReceived);
    assert.equal(result.reported,result.expectedReported);
    assert.match(result.body, /First paragraph<\/p><hr data-imaging-signature-align="left" contenteditable="false"><p>Second paragraph/);
    assert.doesNotMatch(result.body, /Dr Example|data:image/);
    assert.deepEqual(result.doctors,['test-key']);
    const pasted = await win.webContents.executeJavaScript(`(() => {
      const word='<html><head><style>p.MsoNormal {font-family:"Times New Roman",serif;font-size:14pt;line-height:115%;margin:0in 0in 8pt}.WordBold {font-weight:bold}</style></head><body><p class="MsoNormal"><span class="WordBold">LIVER</span><span style="mso-tab-count:1"> </span>Normal</p><script>bad()</script></body></html>';
      const safe=ImagingReportContent.preparePastedMarkup(word);const saved=ImagingReportContent.sanitizeStoredReport(ImagingReportContent.encodeMarkup(safe));
      return {safe,saved};
    })()`);
    assert.match(pasted.saved, /font-family:times new roman, serif/);
    assert.match(pasted.saved, /font-size:14pt/);
    assert.match(pasted.saved, /line-height:115%/);
    assert.match(pasted.saved, /margin-bottom:8pt/);
    assert.match(pasted.saved, /font-weight:bold/);
    assert.match(pasted.saved, /white-space:pre;tab-size:8/);
    assert.doesNotMatch(pasted.saved, /<script|bad\(\)/);
    const pasteResult = await win.webContents.executeJavaScript(`(() => {
      const body=document.querySelector('#imagingTextReportBody'); body.focus();
      const range=document.createRange();range.selectNodeContents(body);range.collapse(false);window.getSelection().removeAllRanges();window.getSelection().addRange(range);
      const data=new DataTransfer();data.setData('text/html','<style>p.MsoNormal {font-family:"Times New Roman",serif;font-size:14pt;margin-bottom:8pt}</style><p class="MsoNormal"><b>Pasted finding</b></p>');
      body.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
      return {text:body.innerText,html:body.innerHTML};
    })()`);
    assert.match(pasteResult.text,/Pasted finding/);
    assert.match(pasteResult.html,/font-family:\s*&quot;times new roman&quot;,\s*serif/i);
    console.log('Signature renders inside A4, moves and saves its placement.');
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
