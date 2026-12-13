let service = null;
function setCloudSyncService(value) { service = value; }
function getCloudSyncService() { return service; }
module.exports = { setCloudSyncService, getCloudSyncService };
