const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('a slower patient lookup cannot replace the newly selected patient', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../frontend/scripts/reception.js'), 'utf8');
  const start = source.indexOf('async function loadResultsVisit(');
  const end = source.indexOf('\nasync function saveResultsForm(', start);
  assert.ok(start >= 0 && end > start);
  let releaseOld;
  const old = new Promise(resolve => { releaseOld = resolve; });
  let shown;
  const scope = {
    API:{request:async url => url === '/api/visits/1' ? old : url === '/api/visits/2' ? {visit:{patient_name:'New patient',bill_no:'B2'},tests:[]} : {report:null}},
    resultsSearchResults:{}, resultsActions:{hidden:false}, resultsVisitDetails:{textContent:'',innerHTML:''},
    document:{getElementById:()=>({})}, syncSelectedResultVisit(){},
    showSelectedResultPatient(_element, visit){shown=visit?.patient_name || null;},
    getUser:()=>({}),hasPermission:()=>true,isPathologyTest:()=>true,
  };
  vm.createContext(scope);
  vm.runInContext('let activeResultsVisitId = null; let resultsVisitRequest = 0;\n' + source.slice(start,end),scope);
  const first = scope.loadResultsVisit('1');
  await scope.loadResultsVisit('2');
  assert.equal(shown,'New patient');
  releaseOld({visit:{patient_name:'Old patient',bill_no:'B1'},tests:[]});
  await first;
  assert.equal(shown,'New patient');
});
