const { test } = require('node:test');
const assert = require('node:assert/strict');
const { canAccessCentralResource: can } = require('../src/services/centralAccessPolicy');

test('owner controls licensing and deletion, while lab roles are tenant and assignment scoped', () => {
  const owner = { id:1, role:'owner', active:true };
  const admin = { id:2, role:'lab_admin', active:true, labId:'lab_a' };
  const agent = { id:3, role:'agent', active:true, labId:'lab_a' };
  const assigned = { labId:'lab_a', assignedAgentId:3 };
  assert.equal(can(owner, 'delete_cloud_case', assigned), true);
  assert.equal(can(owner, 'manage_licenses'), true);
  assert.equal(can(admin, 'view_cloud_case', assigned), true);
  assert.equal(can(admin, 'view_cloud_case', {labId:'lab_b'}), false);
  assert.equal(can(admin, 'manage_licenses', assigned), false);
  assert.equal(can(agent, 'view_cloud_case', assigned), true);
  assert.equal(can(agent, 'view_cloud_case', {labId:'lab_a',assignedAgentId:4}), false);
  assert.equal(can(agent, 'view_cloud_case', {labId:'lab_b',assignedAgentId:3}), false);
  assert.equal(can(agent, 'delete_cloud_case', assigned), false);
  assert.equal(can({...owner, active:false}, 'manage_licenses'), false);
  assert.equal(can(owner, 'unknown_action'), false);
});
