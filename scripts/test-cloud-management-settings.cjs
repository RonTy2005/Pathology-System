const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolveCloudManagementFlags}=require('../src/services/cloudManagementSettings');

test('a linked lab retains its online connection and explicit maintenance flags take precedence',()=>{
  assert.deepEqual(resolveCloudManagementFlags({},false),{enableManagementMonitoring:false,enableCollectorBookings:false,enableCollectorProvision:false});
  assert.deepEqual(resolveCloudManagementFlags({},true),{enableManagementMonitoring:true,enableCollectorBookings:true,enableCollectorProvision:true});
  assert.deepEqual(resolveCloudManagementFlags({LABSHIELD_MANAGEMENT_SYNC:'0',LABSHIELD_COLLECTOR_BOOKINGS:'0',LABSHIELD_COLLECTOR_PROVISION:'0'},true),{enableManagementMonitoring:false,enableCollectorBookings:false,enableCollectorProvision:false});
  assert.equal(resolveCloudManagementFlags({LABSHIELD_MANAGEMENT_SYNC:'1'},false).enableManagementMonitoring,true);
});
