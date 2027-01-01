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
        <script src="/scripts/patient-age.js"></script><script src="/scripts/imaging-report-content.js"></script><script src="/scripts/imaging-report-maker.js"></script></body></html>`);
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
    await win.webContents.executeJavaScript(`window.syncSidebarNavigationGroups = () => {}; window.openImagingTextReport({visit_test_id:1})`);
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
    const wordResult = await win.webContents.executeJavaScript(`(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 200; canvas.height = 50;
      canvas.getContext('2d').fillText('Test image', 10, 30);
      const src = canvas.toDataURL();
      const bytes = Uint8Array.from(atob(src.split(',')[1]), c => c.charCodeAt(0));
      const hex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
      const rtf = String.raw\`{\\rtf1{\\*\\shppict{\\pict\\pngblip\\picwgoal2700\\pichgoal675{\\*\\blipuid 123abc} \${hex}}}{\\nonshppict{\\pict\\wmetafile8 001122}}}\`;
      const shape = '<!--[if gte vml 1]><v:shape style="width:135pt"><v:imagedata src="file:///tmp/test.png"/></v:shape><![endif]-->';
      const html = '<p>Observations</p><table class="MsoNormalTable" border=0><tr><td width="260">'
        + shape + '<![if !vml]><img width="180" height="45" src="file:///tmp/test.png"><![endif]>'
        + '<p><b>Example signer</b></p><p>Credentials</p></td><td></td></tr><tr><td colspan="2">Example disclaimer</td></tr></table>';
      function paste(data) {
        const body = document.querySelector('#imagingTextReportBody');
        body.focus();
        const range = document.createRange(); range.selectNodeContents(body); range.collapse(false);
        window.getSelection().removeAllRanges(); window.getSelection().addRange(range);
        body.dispatchEvent(new ClipboardEvent('paste', { clipboardData:data, bubbles:true, cancelable:true }));
      }
      const data = new DataTransfer(); data.setData('text/html', html);
      window.labLmsDesktop = {takeWordPaste: async () => rtf};
      paste(data);
      await new Promise(resolve => setTimeout(resolve, 50));
      const body = document.querySelector('#imagingTextReportBody');
      const cell = body.querySelector('table td');
      if (!cell?.querySelector('img')) throw Error('No pasted image ' + body.innerHTML.slice(-1000));
      const image = cell.querySelector('img'); await image.decode();
      const result = {
        count:body.querySelectorAll('table img').length,
        image:image.src === src && image.width === 180 && image.naturalWidth === 200,
        border:getComputedStyle(cell).borderTopWidth
      };
      window.savedBody = null;
      document.querySelector('#saveImagingTextDraft').click();
      const saved = ImagingReportContent.sanitizeStoredReport(window.savedBody.reportText);
      result.saved = saved.includes(src) && saved.includes('Example signer') && saved.includes('Credentials')
        && saved.includes('colspan="2">Example disclaimer') && !saved.includes('file:') && !saved.includes('Dr Example');
      const oldRequest = API.request;
      API.request = async (...args) => {
        const response = await oldRequest(...args);
        if (response.report) response.report.reportText = saved;
        return response;
      };
      await window.openImagingTextReport({visit_test_id:1});
      const reopened = document.querySelector('#imagingTextReportBody');
      result.reopened = reopened.querySelector('table img')?.src === src;
      result.vml = ImagingReportContent.preparePastedMarkup('<p>' + shape + '</p>', ImagingReportContent.wordPictures(rtf)).includes(src);
      window.labLmsDesktop = undefined;
      const stripped = new DataTransfer();
      stripped.setData('text/html', '<table class="MsoNormalTable"><tr><td>&nbsp;</td><td></td></tr></table>');
      stripped.setData('text/rtf', rtf);
      paste(stripped);
      result.emptyTable = reopened.querySelectorAll('table')[1]?.querySelector('td img')?.src === src;
      const fileData = new DataTransfer();
      fileData.items.add(new File([bytes], 'picture.png', {type:'image/png'}));
      paste(fileData);
      await new Promise(resolve => setTimeout(resolve, 80));
      result.file = reopened.querySelectorAll('img').length === 3;
      const absent = new DataTransfer();
      absent.setData('text/html', '<p>Example text<img src="file:///tmp/missing.png"></p>');
      paste(absent);
      result.warning = document.querySelector('#imagingTextReportMessage').textContent.includes('picture') &&
        reopened.textContent.includes('Example text') && !reopened.innerHTML.includes('file:');
      return result;
    })()`);
    assert.deepEqual(wordResult, { count:1, image:true, border:'0px', saved:true, reopened:true, vml:true, emptyTable:true, file:true, warning:true });
    const { buildImagingTextReportHtml } = require('../src/utils/imagingTextReportFormatter');
    const reportText = await win.webContents.executeJavaScript('window.savedBody.reportText');
    const html = buildImagingTextReportHtml({study:{test_name:'CT'}, report:{report_text:reportText}, output:true});
    const printWindow = new BrowserWindow({show:false, webPreferences:{preload:path.resolve(__dirname, '../desktop/preload.js')}});
    try {
      printWindow.webContents.on('preload-error', (_event, _path, error) => console.error(error.message));
      await printWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      const preview = await printWindow.webContents.executeJavaScript(`(async () => {
        const cell = document.querySelector('.content table td');
        const image = cell.querySelector('img');
        await image.decode();
        return [image.naturalWidth, getComputedStyle(cell).borderTopWidth, typeof window.labLmsDesktop?.takeWordPaste,
          window.labLmsDesktop?.takeWordPaste() === null];
      })()`);
      assert.deepEqual(preview, [200, '0px', 'function', true]);
      const pdf = await printWindow.webContents.printToPDF({pageSize:'A4', preferCSSPageSize:true});
      assert.ok(pdf.includes(Buffer.from('/Subtype /Image')), 'PDF contains the pasted picture');
    } finally { printWindow.destroy(); }
    console.log('A4 signatures and pasted Word pictures keep their placement, formatting and image data on save and reopen.');
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
