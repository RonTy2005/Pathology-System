const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const root = path.resolve(__dirname, '../frontend');
  const user = { id: 9, role: 'blood_sample_technician', username: 'sample', full_name: 'Sample Tech', permissions: ['edit_patient_entries'], accessControls: {} };
  let submitted = null;
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json');
      if (pathname === '/api/visits/1/tests' && req.method === 'POST') {
        let body = ''; req.on('data', chunk => { body += chunk; });
        return req.on('end', () => { submitted = JSON.parse(body); res.end(JSON.stringify({ added: 1 })); });
      }
      let data = {};
      if (pathname === '/api/auth/me') data = { user };
      else if (pathname === '/api/visits/technician-summary') data = { todaySamples: 5, pendingReports: 2, totalReported: 3 };
      else if (pathname === '/api/visits') data = { visits: [] };
      else if (pathname === '/api/dashboard/overview') data = { overview: {}, logs: [] };
      else if (pathname === '/api/users') data = { users: [] };
      else if (pathname === '/api/settings/branding') data = { businessName: 'Test Lab' };
      else if (pathname === '/api/settings/business') data = { businessName: 'Test Lab' };
      else if (pathname === '/api/patients/search' || pathname === '/api/visits/patient/1') data = [];
      else if (pathname === '/api/visits/latest-for-patient/1') data = { visit: { id: 1, bill_no: 'TEST-1', created_at: '2026-03-05 03:10:42', total: 100, discount: 0, amount_paid: 25, payment_mode: 'cash', sample_source: 'lab' }, tests: [{ visit_test_id: 11, test_id: 1, name: 'Hb', code: 'HB', price: 100 }] };
      else if (pathname === '/api/tests') data = { tests: [{ id: 2, name: 'FBS & PPBS', code: 'FBS_PPBS', category: 'Biochemistry', price: 50 }] };
      res.end(JSON.stringify(data)); return;
    }
    const file = path.resolve(root, `.${pathname}`);
    if (!file.startsWith(root + path.sep)) return res.writeHead(404).end();
    try {
      let body = fs.readFileSync(file);
      if (['/reception.html', '/admin.html', '/technician.html'].includes(pathname)) body = Buffer.from(body.toString().replace('<head>', `<head><script>localStorage.setItem('labToken','test');localStorage.setItem('labUser',${JSON.stringify(JSON.stringify(user))});</script>`));
      res.setHeader('Content-Type', pathname.endsWith('.js') ? 'application/javascript' : pathname.endsWith('.css') ? 'text/css' : 'text/html');
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const win = new BrowserWindow({ show: false, width: 1200, height: 800 });
  try {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/reception.html#patient-management`);
    const overview = await win.webContents.executeJavaScript(`(async () => {
      const nav = document.querySelector('.sidebar-nav');
      const visible = node => node.getClientRects().length > 0;
      const items = Array.from(nav.children).filter(visible).slice(0, 2);
      const link = nav.querySelector('a[href="#technician-overview"]');
      link.click();
      for (let attempt = 0; attempt < 50 && document.getElementById('summaryTodaySamples').textContent !== '5'; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      const state = {
        tabs: items.map(node => (node.querySelector('summary') || node).textContent.trim()),
        active: link.classList.contains('active') && location.hash === '#technician-overview',
        counts: Array.from(document.querySelectorAll('#technicianStatsGrid .stat-value')).filter(visible).map(node => node.textContent),
        financial: visible(document.getElementById('receptionistStatsGrid')),
        studies: visible(document.querySelector('.technician-department-stats')),
      };
      nav.querySelector('a[href="#patient-management"]').click();
      return state;
    })()`);
    assert.deepEqual(overview, { tabs: ['Overview', 'Patients'], active: true, counts: ['5', '2', '3'], financial: false, studies: false });
    console.log('Blood technician Overview precedes Patients and shows only pathology counts.');
    const state = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      try { selectPatientForEdit({ id: 1, name: 'Sample', age: 30, gender: 'Female', phone: '', created_at: '2026-01-01' }); } catch (error) { return reject(error); }
      let attempts = 0;
      const ready = () => {
        if (!document.querySelector('[data-remove-existing-test]')) { if (++attempts > 100) return reject(Error('Visit did not load')); return setTimeout(ready, 20); }
        const search = document.getElementById('editTestSearch'); search.value = 'FBS'; search.dispatchEvent(new Event('input', { bubbles: true }));
        const choose = () => {
          const option = document.querySelector('[data-edit-test-id="2"]');
          if (!option) { if (++attempts > 150) return reject(Error('Test option did not load')); return setTimeout(choose, 20); }
          option.click();
          const changePrice = (container, value) => {
            const input = document.querySelector(container + ' [data-visit-price]');
            if (!input) throw Error('No price input in ' + container);
            input.focus();
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            if (document.activeElement.id !== 'savePatientEditBtn') throw Error('Enter should skip disabled discount');
          };
          try {
            if (!document.getElementById('editPatientDate').disabled) throw Error('Visit date unlocked without permission');
            changePrice('#existingVisitTests', '68.25');
            changePrice('#editSelectedTests', '0');
            const fee = document.getElementById('editCollectionFee');
            if (fee.disabled) throw Error('Collection charge disabled for entry editor');
            fee.value = '25.50';
            fee.dispatchEvent(new Event('input', { bubbles: true }));
          } catch (error) { return reject(error); }
          const result = { entriesVisible: !document.getElementById('patientVisitEditFields').hidden, registrationHidden: getComputedStyle(document.querySelector('[href="#new-visit"]')).display === 'none', paymentDisabled: document.getElementById('editAmountPaid').disabled, referralHidden: document.getElementById('editVisitReferrals').hidden };
          result.total = document.getElementById('editTotal').textContent;
          result.due = document.getElementById('editDue').textContent;
          result.discountDisabled = document.getElementById('editDiscount').disabled;
          document.getElementById('patientEditForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          setTimeout(() => resolve(result), 200);
        }; choose();
      }; ready();
    })`);
    assert.deepEqual(state, { entriesVisible: true, registrationHidden: true, paymentDisabled: true, referralHidden: true, total:'Rs. 93.75', due:'Rs. 68.75', discountDisabled:true });
    assert.deepEqual(submitted, { tests: [{id:2,visitPrice:0}], priceChanges: [{visitTestId:11,visitPrice:68.25}], collectionFee:25.50 });
    console.log('Technician can price new and existing visit tests without registration or payment controls.');
    const checkVisitDate = async (url, method, expectedBody) => {
      const result = await win.webContents.executeJavaScript(`(async () => {
        const original = API.request;
        let saved;
        API.request = async (url, options) => {
          if (url === '/api/visits/patient/1') return [
            {id:1,bill_no:'TEST-1',created_at:'2026-03-05 03:10:42',total:100},
            {id:2,bill_no:'TEST-2',created_at:'2026-02-11 12:15:00',total:80}
          ];
          if (url === '/api/visits/latest-for-patient/1?visitId=2') {
            return {visit:{id:2,bill_no:'TEST-2',created_at:'2026-02-11 12:15:00',total:80, sample_source:'lab'},tests:[]};
          }
          if (options?.body) {
            saved = {url, method:options.method, body:JSON.parse(options.body)};
            return {visit:{id:1}};
          }
          return original(url, options);
        };
        selectPatientForEdit({id:1,name:'Test',age:30,gender:'Female',created_at:'2026-01-01'});
        const field = document.getElementById('editPatientDate');
        for (let i=0; i<150 && field.disabled; i++) await new Promise(resolve => setTimeout(resolve,10));
        if (field.disabled || field.readOnly || field.type !== 'datetime-local') throw Error('Visit date locked');
        if (new Date(field.value).toISOString() !== '2026-03-05T03:10:00.000Z') throw Error('Incorrect visit time');
        document.querySelector('[data-edit-history-visit="2"]').click();
        for (let i=0; i<150 && field.disabled; i++) await new Promise(resolve => setTimeout(resolve,10));
        if (field.disabled || new Date(field.value).toISOString() !== '2026-02-11T12:15:00.000Z') throw Error('Incorrect older visit time');
        if (!document.getElementById('managementSelectedPatient').textContent.includes('TEST-2')) throw Error('Incorrect bill selected');
        field.value = '';
        if (field.checkValidity()) throw Error('Blank date allowed');
        field.value = '2026-03-04T09:11';
        field.dispatchEvent(new Event('input',{bubbles:true}));
        const preview = document.getElementById('generateEditedBillBtn');
        if (preview.form !== patientEditForm || preview.parentElement.hidden === hasPermission('manage_billing')) throw Error('Bill preview permission or location');
        document.getElementById('savePatientEditBtn').click();
        for (let i=0; i<150 && patientEditForm.dataset.saving; i++) await new Promise(resolve => setTimeout(resolve,10));
        return saved;
      })()`);
      assert.deepEqual(result, {url, method, body:{...expectedBody,registrationTime:new Date('2026-03-04T09:11').toISOString()}});
    };
    user.permissions.push('backdate_registration');
    await win.loadURL(`http://127.0.0.1:${server.address().port}/reception.html?techDate=1#patient-management`);
    await checkVisitDate('/api/visits/2/tests', 'POST', {priceChanges:[]});
    user.permissions = [];
    user.accessControls = {edit_patient_details:true};
    await win.loadURL(`http://127.0.0.1:${server.address().port}/reception.html?details=1#patient-management`);
    assert.equal(await win.webContents.executeJavaScript(`(() => {
      selectPatientForEdit({id:1,name:'Test',age:30,gender:'Female',created_at:'2026-01-01'});
      return document.getElementById('editPatientDate').disabled && !document.getElementById('editPatientName').disabled;
    })()`), true);
    user.accessControls = {};
    user.role = 'receptionist';
    user.permissions = ['manage_patients', 'manage_billing'];
    await win.loadURL(`http://127.0.0.1:${server.address().port}/reception.html?registration=1#new-visit`);
    const billing = await win.webContents.executeJavaScript(`(async () => {
      const el = id => document.getElementById(id);
      const press = (field, key) => {
        field.focus();
        field.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}));
        return document.activeElement.id;
      };
      const fill = (input, value) => {
        input.value = value;
        input.dispatchEvent(new Event('input', {bubbles:true}));
      };
      if (!el('registrationTime').disabled || press(el('patientGender'), 'Enter') !== 'sampleSource') {
        throw Error('Registration time should be locked and skipped without permission');
      }
      el('testSearch').value = 'FBS';
      await searchTests('FBS');
      document.querySelector('[data-test-id="2"]').click();
      const price = document.querySelector('[data-visit-price]');
      const order = [press(el('testSearch'), 'Enter'), press(el('discount'), 'Tab'), press(el('discount'), 'Enter')];
      price.focus();
      fill(price, '-1');
      const invalid = !price.checkValidity();
      fill(price, '30.75');
      const afterEdit = press(price, 'Enter');
      fill(el('discount'), '5');
      fill(el('amountPaid'), '20.25');
      selectRegistrationTest({name:'Profile', bundle_components:[{id:2,name:'FBS & PPBS',price:50},{id:3,name:'Hb',price:100}]}, selectedTests);
      renderSelectedTests();
      const fields = [...document.querySelectorAll('[data-visit-price]')].map(input => [input.value, input.tabIndex]);
      const result = { order, invalid, afterEdit, fields, subtotal:el('subtotal').textContent, total:el('total').textContent, due:el('due').textContent };
      fill(el('collectionFee'), '25.50');
      result.withFee = ['testCharges','subtotal','total','due'].map(id => el(id).textContent);
      fill(el('collectionFee'), '');
      result.afterClearing = el('due').textContent;
      fill(el('collectionFee'), '25.50');
      const original = API.request;
      API.request = async (url, options) => {
        if (url === '/api/visits' && options?.method === 'POST') {
          result.hasTime = 'registrationTime' in JSON.parse(options.body);
          result.age = JSON.parse(options.body).patient.age;
          result.tests = JSON.parse(options.body).tests;
          result.fee = JSON.parse(options.body).collectionFee;
          return {visit:{id:42,bill_no:'TEST-42'}};
        }
        return original(url, options);
      };
      el('patientName').value='Sample';
      el('patientAge').value='5 years 6 months';
      el('visitForm').requestSubmit();
      await new Promise(resolve => setTimeout(resolve, 50));
      result.nextPatientFee = el('collectionFee').value;
      return result;
    })()`);
    assert.deepEqual(billing.order, ['discount', 'testSearch', 'amountPaid']);
    assert.equal(billing.afterEdit, 'discount');
    assert.equal(billing.invalid, true);
    assert.deepEqual(billing.fields, [['30.75', -1], ['100', -1]]);
    assert.equal(billing.subtotal, 'Rs. 130.75');
    assert.equal(billing.total, 'Rs. 125.75');
    assert.equal(billing.due, 'Rs. 105.50');
    assert.deepEqual(billing.withFee, ['Rs. 130.75', 'Rs. 156.25', 'Rs. 151.25', 'Rs. 131.00']);
    assert.equal(billing.afterClearing, billing.due);
    assert.equal(billing.hasTime, false);
    assert.equal(billing.age, '5 years 6 months');
    assert.equal(billing.fee, 25.50);
    assert.equal(billing.nextPatientFee, '');
    assert.equal(billing.tests[0].visitPrice, 30.75);
    assert.equal(billing.tests[1].visitPrice, undefined);
    console.log('Registration accepts lower prices and skips price boxes during Enter and Tab navigation.');

    await win.loadURL(`http://127.0.0.1:${server.address().port}/reception.html?edit=1#patient-management`);
    const edited = await win.webContents.executeJavaScript(`(async () => {
      const events = [];
      const original = API.request;
      let saved = 100;
      let savedFee = 0;
      API.request = async (url, options) => {
        if (url === '/api/patients/1' && options?.method === 'PATCH') {
          const body = JSON.parse(options.body);
          const change = body.priceChanges[0];
          await new Promise(resolve => setTimeout(resolve, 15));
          if (change) saved = change.visitPrice;
          if (body.collectionFee !== undefined) savedFee = body.collectionFee;
          events.push(['saved',body.visitId,change?.visitTestId ?? null,saved,savedFee]);
          return {visit:{id:1}};
        }
        const data = await original(url, options);
        if (url.startsWith('/api/visits/latest-for-patient/')) {
          data.tests[0].price = saved;
          data.visit.collection_fee = savedFee;
          data.visit.total = saved + savedFee;
        }
        return data;
      };
      window.open = () => ({close(){}});
      openHtmlBill = (id, print) => events.push([print ? 'print' : 'view', id, saved, savedFee]);
      for (const [action, price, fee] of [['generateEditedBillBtn', '68.25', '20.50'], ['printEditedBillBtn', '0'], ['generateEditedBillBtn', '0', ''], ['savePatientEditBtn', '120']]) {
        selectPatientForEdit({id:1,name:'Test',age:30,gender:'Female',created_at:'2026-01-01'});
        const input = () => document.querySelector('#existingVisitTests [data-visit-price]');
        for (let i=0; i<100 && !input(); i++) await new Promise(resolve => setTimeout(resolve,10));
        if (!input() || Number(input().value) !== saved) throw Error('Price did not reopen');
        const charge = document.getElementById('editCollectionFee');
        if (charge.disabled || Number(charge.value) !== savedFee) throw Error('Collection charge did not reopen');
        input().value = price;
        input().dispatchEvent(new Event('input', {bubbles:true}));
        if (fee !== undefined) {
          charge.value = fee;
          charge.dispatchEvent(new Event('input', {bubbles:true}));
        }
        if (!input().checkValidity() || document.getElementById('editBillChangedBanner').hidden) throw Error('Edit rejected');
        events.push(document.getElementById('editTotal').textContent);
        document.getElementById(action).click();
        for (let i=0; i<150 && patientEditForm.dataset.saving; i++) await new Promise(resolve => setTimeout(resolve,10));
      }
      return events;
    })()`);
    assert.deepEqual(edited, ['Rs. 88.75', ['saved',1,11,68.25,20.50], ['view',1,68.25,20.50],
      'Rs. 20.50', ['saved',1,11,0,20.50], ['print',1,0,20.50],
      'Rs. 0.00', ['saved',1,null,0,0], ['view',1,0,0], 'Rs. 120.00', ['saved',1,11,120,0]]);
    console.log('Existing bill saves prices and collection charges before preview and print, including clearing the fee alone.');
    user.permissions.push('backdate_registration');
    await win.loadURL(`http://127.0.0.1:${server.address().port}/reception.html?backdate=1#new-visit`);
    const enteredTime = await win.webContents.executeJavaScript(`(async () => {
      const field = document.getElementById('registrationTime');
      if (field.disabled || field.readOnly) throw Error('Registration time should be editable');
      const original = API.request;
      let submitted;
      API.request = async (url, options) => {
        if (url !== '/api/patients' || options?.method !== 'POST') return original(url, options);
        submitted = JSON.parse(options.body);
        return {patient:{patient_code:'TEST'}};
      };
      document.getElementById('patientName').value = 'Sample';
      document.getElementById('patientAge').value = '32';
      field.value = '2025-12-10T09:45';
      document.getElementById('savePatientDetailsBtn').click();
      return submitted.registrationTime;
    })()`);
    assert.equal(enteredTime, '2025-12-10T09:45');
    await win.loadURL(`http://127.0.0.1:${server.address().port}/reception.html?date=1#patient-management`);
    assert.equal(await win.webContents.executeJavaScript("document.getElementById('registrationTime').disabled"), false);
    await checkVisitDate('/api/patients/1', 'PATCH', {visitId:2});
    console.log('Visit date changes work for both entry editors and reception. Details-only users cannot change them.');

    user.role = 'admin';
    user.permissions = ['manage_patients'];
    const adminPage = `http://127.0.0.1:${server.address().port}/admin.html`;
    await win.loadURL(adminPage);
    const registration = await win.webContents.executeJavaScript(`(async () => {
      const link = document.getElementById('adminNewPatientLink');
      const frame = document.getElementById('adminNewPatientFrame');
      const group = link.closest('details');
      group.querySelector('summary').click();
      if (!link.offsetWidth || frame.hasAttribute('src')) throw Error('Registration link hidden or form loaded too early');
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Registration frame failed to load')), 4000);
        frame.onload = () => { clearTimeout(timer); resolve(); };
        link.click();
      });
      const doc = frame.contentDocument;
      doc.getElementById('patientName').value = 'Test draft';
      document.querySelector('[href="#window-overview"]').click();
      link.click();
      return {
        group: group.querySelector('summary').textContent,
        visible: !!frame.offsetWidth && !!doc.getElementById('visitForm').offsetWidth,
        sidebarHidden: !doc.querySelector('.sidebar').offsetWidth,
        draft: frame.contentDocument.getElementById('patientName').value
      };
    })()`);
    assert.deepEqual(registration, { group: 'Patients', visible: true, sidebarHidden: true, draft: 'Test draft' });
    const ana = await win.webContents.executeJavaScript(`(() => {
      testsCache = [
        {id:12,name:'Semen Analysis',price:350},
        {id:13,name:'ANF (Anti Nuclear Factor) Qualitative',sample_type:'Serum',price:400}
      ];
      testCatalogSearch.value = 'ANA';
      testCatalogSearch.dispatchEvent(new Event('input', {bubbles:true}));
      const first = testList.querySelector('.list-item');
      return [first.querySelector('strong').textContent, first.querySelector('[data-preview-test]').dataset.previewTest];
    })()`);
    assert.deepEqual(ana, ['ANA / ANF (Anti Nuclear Antibody) - Qualitative', '13']);
    console.log('Searching ANA in the catalogue shows the existing qualitative ANF report first with its preview.');
    user.permissions = ['edit_patient_entries', 'manage_billing'];
    await win.loadURL(adminPage + '?restricted=1#window-new-visit');
    const restricted = await win.webContents.executeJavaScript(`({
      hidden: document.getElementById('adminNewPatientLink').hidden,
      loaded: document.getElementById('adminNewPatientFrame').hasAttribute('src'),
      management: !document.getElementById('adminPatientManagementLink').hidden,
      overview: !document.getElementById('window-overview').hidden
    })`);
    assert.deepEqual(restricted, { hidden: true, loaded: false, management: true, overview: true });
    console.log('Admin registration, draft retention and denied direct navigation passed.');
    user.role = 'blood_sample_technician';
    user.permissions = ['enter_blood_results'];
    for (const page of ['technician.html', 'reception.html#results-entry']) {
      await win.loadURL(`http://127.0.0.1:${server.address().port}/${page}`);
      const sputum = await win.webContents.executeJavaScript(`(async () => {
        const tech = typeof loadPatientVisit === 'function';
        const load = tech ? loadPatientVisit : loadResultsVisit;
        const save = tech ? saveResultForm : saveResultsForm;
        const test = { id: 11, test_id: 1, name: 'Sputum AFB (2 Days)', category:'Microbiology', status:'pending', results:[],
          sputum_dates: {'Day 1 date':'2025-12-31','Day 2 date':'2026-01-01'} };
        const parameters = ['Day 1 date','Day 1 result','Day 2 date','Day 2 result'].map(parameter_name => ({parameter_name}));
        let submittedDates;
        API.request = async (url, options) => {
          if (url === '/api/visits/1') return { visit:{}, tests:[test] };
          if (url.startsWith('/api/tests?')) return { tests:[{id:1, name:test.name, parameters}] };
          if (url.endsWith('/results')) {
            submittedDates = JSON.parse(options.body);
            test.results = submittedDates.parameters;
          }
          return {};
        };
        await load(1);
        const dates = document.getElementById(tech ? 'searchReportDates' : 'resultsReportDates');
        for (const input of ['[data-report-received]', '[data-report-reported]']) {
          const field = dates.querySelector(input);
          if (!field || field.disabled || field.readOnly) throw Error('Report date locked without backdating permission');
        }
        dates.querySelector('[data-report-received]').value = '2025-12-30T10:00';
        dates.querySelector('[data-report-reported]').value = '2026-01-03T15:00';
        const fields = () => [...document.querySelectorAll('[data-result-form] [data-parameter-row] [data-value-bold]')];
        const initial = fields().map(input => [input.type,input.value]);
        fields()[1].value = 'First result';
        fields()[2].value = '2026-01-03';
        fields()[3].value = 'Second result';
        await save(fields()[0].closest('form'));
        if (submittedDates.receivedAt !== new Date('2025-12-30T10:00').toISOString()
            || submittedDates.reportedAt !== new Date('2026-01-03T15:00').toISOString()
            || 'registrationTime' in submittedDates) throw Error('Report dates not saved independently');
        if (Object.keys(getReportDisplayDateValues(dates)).length) throw Error('Saved report dates still marked as changed');
        await load(1);
        return {initial, reopened: fields().map(input => input.value)};
      })()`);
      assert.deepEqual(sputum, {initial:[['date','2025-12-31'],['text',''],['date','2026-01-01'],['text','']],
        reopened:['2025-12-31','First result','2026-01-03','Second result']});
      const pregnancyRows = require('../src/services/urinePregnancy').entryRows({name:'Preg Colour'}, [
        {parameter_name:'Urine hCG, Qualitative Result', normal_range:'Historical reference'},
        {parameter_name:'Kit / Platform'}, {parameter_name:'Method / Assay'},
      ]);
      const pregnancy = await win.webContents.executeJavaScript(`(async () => {
        const tech = typeof loadPatientVisit === 'function';
        const load = tech ? loadPatientVisit : loadResultsVisit;
        const save = tech ? saveResultForm : saveResultsForm;
        const test = {id:11, test_id:1, name:'Preg Colour', category:'Serology', status:'pending', results:[]};
        API.request = async (url, options) => {
          if (url === '/api/visits/1') return {visit:{}, tests:[test]};
          if (url.startsWith('/api/tests?')) return {tests:[{id:1, name:test.name, parameters:${JSON.stringify(pregnancyRows)}}]};
          if (url.endsWith('/results')) test.results = JSON.parse(options.body).parameters;
          return {};
        };
        await load(1);
        const field = () => document.querySelector('[data-result-form] [data-parameter-row] input[list]');
        const rows = field().form.querySelectorAll('[data-parameter-row]');
        const result = [rows.length, rows[0].querySelector('span').textContent.trim(), field().value, Array.from(field().list.options, option => option.value)];
        for (const value of ['Positive', 'Negative']) {
          field().value = value;
          field().dispatchEvent(new Event('input', {bubbles:true}));
          await save(field().form);
          await load(1);
          result.push(field().value);
        }
        return result;
      })()`);
      assert.deepEqual(pregnancy, [1, 'Result', '', ['Positive','Negative'], 'Positive', 'Negative']);
      const culture = await win.webContents.executeJavaScript(`(async () => {
        const tech = typeof loadPatientVisit === 'function';
        const load = tech ? loadPatientVisit : loadResultsVisit;
        const save = tech ? saveResultForm : saveResultsForm;
        const test = { id: 11, test_id: 1, name: 'Urine Culture & Sensitivity', category:'Microbiology', status:'pending', results:[] };
        API.request = async (url, options) => {
          if (url === '/api/visits/1') return { visit:{}, tests:[test] };
          if (url.startsWith('/api/tests?')) return { tests:[{id:1, name:test.name, parameters:[]}] };
          if (url.endsWith('/results')) test.results = JSON.parse(options.body).parameters;
          return {};
        };
        await load(1);
        const select = () => document.querySelector('[data-culture-format]');
        const form = () => select().closest('form');
        const set = value => { select().value = value; select().dispatchEvent(new Event('change', { bubbles:true })); };
        const field = name => form().querySelector('[data-parameter-name="' + name + '"] [data-value-bold]');
        const result = {initial:select().value, visible:!!select().offsetWidth};
        set('Growth');
        result.empty = [...form().querySelectorAll('.urine-cs-drugs [data-value-bold]')].filter(input => !input.value).length;
        field('Organism Isolated').value = 'Test entry';
        field('Amikacin (AK)').value = 'HS';
        set('No growth');
        result.noGrowth = !field('Amikacin (AK)') && field('Impression').value.includes('no growth');
        set('Growth');
        await save(form());
        await load(1);
        result.saved = [select().value, field('Organism Isolated').value, field('Amikacin (AK)').value];
        set('No growth');
        field('Impression').value = 'Edited statement';
        await save(form());
        test.status = 'reported';
        await load(1);
        result.reopened = [select().value, select().disabled, field('Impression').value, field('Impression').disabled, test.results.length];
        test.status = 'completed';
        test.results = [{parameter_name:'Culture, Urine', value:'Original finding'}];
        await load(1);
        const warning = form().querySelector('[data-legacy-culture-warning]');
        result.legacy = [field('Culture, Urine').value, warning.hidden];
        set('No growth');
        result.legacy.push(!warning.hidden);
        set('');
        result.legacy.push(field('Culture, Urine').value);
        set('No growth');
        await save(form());
        result.legacy.push(select().options[0].disabled);
        Object.assign(test, { name:'Urine RE/CS', code:'URINERECS', results:[], status:'pending',
          routine_parameters:[{parameter_name:'Colour'}, {parameter_name:'Sediment'}] });
        await load(1);
        field('Colour').value = 'Routine draft';
        try { await save(form()); } catch (error) { result.requiresChoice = /Choose Growth/.test(error.message); }
        set('Growth');
        field('Organism Isolated').value = 'Combined test';
        set('No growth');
        result.keptDraft = field('Colour').value;
        set('Growth');
        await save(form());
        await load(1);
        result.combined = [field('Colour').value, select().value, field('Organism Isolated').value];
        set('No growth');
        await save(form());
        test.status = 'reported';
        await load(1);
        result.final = [field('Colour').value, field('Colour').disabled, select().value, !!field('Organism Isolated')];
        for (const specimen of ['Urine', 'Pus', 'Stool']) {
          Object.assign(test, { name:specimen + ' C/S', code:'', results:[], status:'pending' });
          await load(1);
          set('Growth');
          const picker = form().querySelector('[data-culture-organism]');
          const organism = field('Organism Isolated');
          if (picker.options.length !== 6 || organism.value || field('Specimen').value !== specimen) throw Error('Incorrect defaults for ' + specimen);
          picker.selectedIndex = 2;
          picker.dispatchEvent(new Event('change', {bubbles:true}));
          if (organism.value !== 'Klebsiella pneumoniae') throw Error('Selection did not fill organism');
          organism.value += ' edited';
          organism.dispatchEvent(new Event('input', {bubbles:true}));
          await save(form());
          await load(1);
          if (field('Organism Isolated').value !== 'Klebsiella pneumoniae edited') throw Error('Edit lost for ' + specimen);
          set('No growth');
          if (form().querySelector('[data-culture-organism]')) throw Error('Stale picker');
        }
        Object.assign(test, { name:'Sputum Culture & Sensitivity', code:'SPUTUMCS', results:[], status:'pending' });
        await load(1);
        set('Growth');
        field('Organism Isolated').value = 'Sample';
        field('Antibiotic 1').value = 'First';
        field('Sensitivity 1').value = 'Result A';
        const addRow = () => form().querySelector('[data-add-antibiotic]').click();
        addRow();
        addRow();
        field('Antibiotic 3').value = 'Unfinished';
        form().querySelectorAll('.sputum-sensitivity-row button')[1].click();
        set('No growth');
        result.sputumNoGrowth = [field('Impression').value, !!field('Antibiotic 1')];
        set('Growth');
        await save(form());
        await load(1);
        result.sputum = [field('Specimen').value, field('Antibiotic 1').value, field('Sensitivity 1').value,
          !!field('Antibiotic 2'), field('Antibiotic 3').value, !!field('Amikacin (AK)')];
        test.status = 'reported';
        await load(1);
        result.locked = field('Antibiotic 1').disabled && !form().querySelector('[data-add-antibiotic]');
        return result;
      })()`);
      assert.deepEqual(culture, {initial:'', visible:true, empty:37, noGrowth:true, saved:['Growth','Test entry','HS'], reopened:['No growth',true,'Edited statement',true,3],
        legacy:['Original finding', true, true, 'Original finding', true], requiresChoice:true, keptDraft:'Routine draft',
        combined:['Routine draft','Growth','Combined test'], final:['Routine draft',true,'No growth',false],
        sputumNoGrowth:['No growth.',false], sputum:['Sputum','First','Result A',false,'Unfinished',false], locked:true});
    }
    console.log('Urine and sputum C/S selection, switching, saved values and finalized read-only fields passed in technician and reception workspaces.');
  } finally { win.destroy(); server.close(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
