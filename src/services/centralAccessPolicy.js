// Central website authorization rules. Callers must authenticate the account
// first and load lab/case ownership from trusted server-side records.
const OWNER_ACTIONS = new Set(['manage_labs', 'manage_licenses', 'manage_payments', 'manage_users', 'view_cloud_case', 'delete_cloud_case']);
const LAB_ADMIN_ACTIONS = new Set(['view_lab_cases', 'view_cloud_case']);
const AGENT_ACTIONS = new Set(['view_assigned_cases', 'view_cloud_case']);

function canAccessCentralResource(account, action, resource = {}) {
  if (!account || account.active !== true || !Number.isSafeInteger(account.id) || account.id <= 0) return false;
  if (account.role === 'owner') return OWNER_ACTIONS.has(action);
  if (!account.labId || typeof account.labId !== 'string' || account.labId !== resource.labId) return false;
  if (account.role === 'lab_admin') return LAB_ADMIN_ACTIONS.has(action);
  if (account.role === 'agent') {
    if (!AGENT_ACTIONS.has(action)) return false;
    // List endpoints must also scope their database query by the agent ID.
    return action === 'view_assigned_cases' || resource.assignedAgentId === account.id;
  }
  return false;
}

module.exports = { canAccessCentralResource };
