// This policy is only one part of the booking flow: the server must obtain
// account, lab and collector association from authenticated database records.
// It never trusts a lab ID, collector ID or permission sent by the browser.
export function canCollectorAction(account, link, action, resource = {}) {
  if (!account || account.role !== 'agent' || account.active !== true || !Number.isSafeInteger(account.id)
    || !link || link.active !== true || link.accountId !== account.id || link.labId !== account.labId
    || resource.labId !== account.labId || !link.associateKey || resource.associateKey !== link.associateKey) return false;
  const permissions = new Set(Array.isArray(account.permissions) ? account.permissions : []);
  if (action === 'create_booking') return permissions.has('manage_patients') && permissions.has('manage_billing');
  if (resource.createdByAccountId !== account.id) return false;
  if (action === 'view_own_booking') return true;
  if (action === 'record_due_payment') return permissions.has('manage_billing') && permissions.has('collect_due_payments');
  return false;
}
