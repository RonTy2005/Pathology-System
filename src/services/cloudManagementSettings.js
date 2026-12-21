// A lab explicitly linked to the portal keeps that choice across restarts.
// Environment settings remain available for maintenance and tests.
function resolveCloudManagementFlags(env, enabled) {
  const flag = name => env[name] === '1' || (env[name] === undefined && enabled === true);
  return {
    enableManagementMonitoring: flag('LABSHIELD_MANAGEMENT_SYNC'),
    enableCollectorBookings: flag('LABSHIELD_COLLECTOR_BOOKINGS'),
    enableCollectorProvision: flag('LABSHIELD_COLLECTOR_PROVISION'),
  };
}
module.exports={resolveCloudManagementFlags};
