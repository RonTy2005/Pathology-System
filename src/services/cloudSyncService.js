const { getOrCreateCloudInstallationIdentity } = require('./cloudInstallationIdentity');
const { createCloudSyncQueue } = require('./cloudSyncQueue');
const { installCloudSyncChangeTracking } = require('./cloudSyncChangeTracking');
const { createCloudSnapshotBuilder } = require('./cloudSnapshot');
const { createCloudSyncPump } = require('./cloudSyncPump');
const { createCloudSyncTransport } = require('./cloudSyncTransport');
const { createCloudSamplePreviewPublisher } = require('./cloudSamplePreview');
const { createCloudMonitoringSync } = require('./cloudMonitoringSync');
const { createCloudCatalogueSync } = require('./cloudCatalogueSync');
const { createCloudStaffIdentity } = require('./cloudStaffIdentity');
const { createCloudBookingImportService } = require('./cloudBookingImportService');
const { createCloudStaffImportService } = require('./cloudStaffImportService');
const { createCloudStaffPushService } = require('./cloudStaffPushService');
const { createCloudCollectorProvision } = require('./cloudCollectorProvision');
const { createCloudBillProfileSync } = require('./cloudBillProfileSync');
const { createCloudCollectionRequestService } = require('./cloudCollectionRequestService');

async function startCloudSyncService({ run, get, all, transaction, portalUrl, dependencies, buildSnapshot, readQueue, fetchImpl, intervalMs = 15000, licenseStatus = null, discoverLabLink = false, enableManagementMonitoring = false, enableCollectorBookings = false, enableCollectorProvision = false, enableStaffSync = false, onError = () => {} }) {
  const base = new URL(portalUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw new Error('Invalid cloud portal URL');
  const { labId, credential, startAfterVisitId } = await getOrCreateCloudInstallationIdentity({ run, get });
  const opts = { credential, ...(fetchImpl ? { fetchImpl } : {}) };
  const enrollment = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/labs/${labId}` });
  const sync = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/sync/${labId}` });
  const revoke = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/revoke/${labId}` });
  const queue = createCloudSyncQueue({ run, all });
  await queue.initialize();
  await transaction(async () => {
    await installCloudSyncChangeTracking(run, { replaceExisting: true, newerThanVisitId: startAfterVisitId, trackRelatedSettings: true });
    // Recover any new visits created after enrollment but before the triggers were installed.
    await run(`INSERT OR IGNORE INTO cloud_sync_queue (visit_id, revision, attempts, next_attempt_at, dirty, updated_at)
      SELECT id, 1, 0, 0, 1, CAST(strftime('%s','now') AS INTEGER) * 1000 FROM visits WHERE id > ?`, [startAfterVisitId]);
  });
  {
    const read = readQueue || ((work) => work({ get, all }));
    queue.pending = (now = Date.now()) => read((reader) => reader.all('SELECT visit_id, revision, attempts FROM cloud_sync_queue WHERE visit_id > ? AND dirty = 1 AND next_attempt_at <= ? ORDER BY updated_at, visit_id LIMIT 25', [startAfterVisitId, now]));
  }
  if (readQueue) {
    queue.pendingRevocations = (now = Date.now()) => readQueue((reader) => reader.all('SELECT token, attempts FROM cloud_sync_revocations WHERE next_attempt_at <= ? ORDER BY created_at LIMIT 25', [now]));
  }
  const builder = buildSnapshot || createCloudSnapshotBuilder({ get, all, ...dependencies });
  const onlineAllowed = () => {
    const state = licenseStatus?.();
    return !state || (state.online && state.writable);
  };
  let registered = false;
  let running = false;
  let lastError = '';
  let lastSyncedAt = null;
  let monitoring = null;
  let monitoringStarted = false;
  let monitoringLastSyncedAt = null;
  let monitoringError = '';
  let catalogue = null;
  let billProfile = null;
  let billProfileStarted = false;
  let initialProfileSync = null;
  let billProfileTimer;
  let catalogueStarted = false;
  let catalogueLastSyncedAt = null;
  let catalogueError = '';
  let staffIdentity = null;
  let staffIdentityTransport = null;
  let collectorLinkTransport = null;
  let syncRetirements;
  let bookingImporter = null;
  let collectionRequests = null;
  let collectionRequestsStarted = false;
  let collectionRequestsTimer;
  let bookingsStarted = false;
  let bookingsLastSyncedAt = null;
  let bookingsError = '';
  let staffImporter = null;
  let staffPusher = null;
  let staffStarted = false;
  let staffRunning = false;
  let staffLastSyncedAt = null;
  let staffError = '';
  let collectorProvision = null;
  let collectorProvisionStarted = false;
  let provisionRun = null;
  let collectorProvisionError = '';
  let stopped = false;
  let linkCheck = null;
  let linkMessage = '';
  let nextLinkCheck = 0;
  let managementReady = !discoverLabLink;
  function activationMessage() {
    if (!onlineAllowed()) return 'Online accounts require an active Hybrid, Growth or Forever Free licence.';
    if (!enableManagementMonitoring || !enableCollectorProvision) return 'Online collector activation is disabled on this server.';
    if (!registered) return 'Waiting for the server to connect to the cloud.';
    if (!managementReady) return linkMessage || 'Linking this installation to the website automatically.';
    return collectorProvisionError;
  }
  // Reuse the QR enrollment response on startup. Older Workers can acknowledge
  // QR uploads without a website link, so wait for explicit confirmation.
  async function checkLabLink(force = false, enrollmentResult) {
    if (!onlineAllowed() || managementReady || !registered || stopped || !enableManagementMonitoring) return;
    if (linkCheck) return linkCheck;
    if (!force && Date.now() < nextLinkCheck) return;
    nextLinkCheck = Date.now() + 5 * 60 * 1000;
    linkCheck = (async () => {
      try {
        const answer = enrollmentResult ?? await enrollment.enroll(true);
        if (stopped) return;
        if (answer?.linked !== true) {
          linkMessage = 'QR registration succeeded. The website link is pending and will retry automatically.';
          return;
        }
        if (typeof answer.active !== 'boolean') throw new Error('Invalid link response');
        if (!answer.active) {
          linkMessage = 'This lab is inactive on the website. Contact the platform owner.';
          return;
        }
        await initializeManagement();
        if (stopped) { service.stop(); return; }
        Object.assign(service, managementMethods());
        managementReady = true;
        linkMessage = '';
        startQueues();
        await run('UPDATE cloud_management_settings SET enabled=1 WHERE id=1').catch(onError);
      } catch (error) {
        linkMessage = 'Could not verify the website connection. Check the internet connection and retry.';
        onError(error);
      }
    })();
    try { await linkCheck; } finally { linkCheck = null; }
  }
  let associateTransport = null;
  let lastAssociate = 0;
  let associateLinksRunning=false;
  async function syncAssociateEdit(row) {
    if (!associateTransport) return false;
    try {
      const result=await associateTransport.provisionCollector({
        action:'editAssociate',sourceAssociateKey:row.source_associate_key,requestId:row.request_id,
        previousUsername:row.online_username,username:row.new_username,passwordHash:row.new_hash
      });
      if (!result?.updated) throw new Error('Invalid associate update response');
      await transaction(async()=>{
        const change=await run('DELETE FROM associate_login_changes WHERE associate_id=? AND request_id=?',[row.associate_id,row.request_id]);
        if (!change.changes) return;
        await run('UPDATE online_associate_links SET online_username=?,sync_status=? WHERE associate_id=?',
          [row.new_username,result.activated?'active':'pending',row.associate_id]);
        if (result.activated) await run('DELETE FROM associate_online_requests WHERE associate_id=?',[row.associate_id]);
        else if (row.new_hash) await run('UPDATE associate_online_requests SET password_hash=? WHERE associate_id=?',[row.new_hash,row.associate_id]);
        if (row.new_username!==row.online_username) {
          await run("DELETE FROM online_collection_assignees WHERE username=? AND role='associate'",[row.online_username]);
          await run("UPDATE collection_requests SET assignee_username=? WHERE assignee_username=? COLLATE NOCASE AND assignee_role='associate' AND sync_status='pending'",[row.new_username,row.online_username]);
        }
      });
    } catch (error) {
      // A new offline registration can still be waiting for its first upload.
      if (error.status===404 && row.sync_status==='pending') return false;
      if (error.code==='username_conflict' || error.code==='revision_conflict' || error.status===404)
        await run('UPDATE associate_login_changes SET conflict=1,password_hash=NULL WHERE request_id=?',[row.request_id]);
      else onError(error);
    }
    return true;
  }
  async function flushAssociateLinks() {
    if (!onlineAllowed()) return;
    if(!collectorLinkTransport || !registered || associateLinksRunning)return;
    associateLinksRunning=true;
    try {
      const rows=await all(`SELECT l.associate_id,l.online_username,c.source_associate_key,a.name,r.password_hash,l.sync_status,
        e.request_id,e.username AS new_username,e.password_hash AS new_hash FROM online_associate_links l
        LEFT JOIN associate_online_requests r ON r.associate_id=l.associate_id
        LEFT JOIN associate_login_changes e ON e.associate_id=l.associate_id AND e.conflict=0
        JOIN cloud_collector_identity c ON c.associate_id=l.associate_id JOIN associates a ON a.id=l.associate_id
        WHERE (l.sync_status='pending' OR e.request_id IS NOT NULL) AND a.active=1 AND a.associate_type='partner'
          AND (r.status IS NULL OR r.status='pending') AND (SELECT online_ids_enabled FROM business_settings WHERE id=1)=1
        ORDER BY l.associate_id<=?,l.associate_id LIMIT 25`,[lastAssociate]);
      for(const row of rows) {
        lastAssociate=row.associate_id;
        if (row.request_id && await syncAssociateEdit(row)) continue;
        if (row.password_hash) {
          if (!associateTransport) continue;
          try {
            const response=await associateTransport.provisionCollector({role:'associate',username:row.online_username,
              sourceAssociateKey:row.source_associate_key,fullName:row.name,passwordHash:row.password_hash});
            if (row.request_id && (response?.activated || response?.pendingApproval)) {
              await syncAssociateEdit(row);
              continue;
            }
            if (response?.activated!==true) continue;
            await transaction(async()=>{
              await run("UPDATE online_associate_links SET sync_status='active' WHERE associate_id=? AND online_username=?",[row.associate_id,row.online_username]);
              await run('DELETE FROM associate_online_requests WHERE associate_id=?',[row.associate_id]);
            });
          } catch (error) {
            if (error.code==='username_conflict' || error.code==='revision_conflict')
              await run("UPDATE associate_online_requests SET status='conflict' WHERE associate_id=?",[row.associate_id]);
            else onError(error);
          }
          continue;
        }
        const result=await collectorLinkTransport.linkCollector({collectorUsername:row.online_username,sourceAssociateKey:row.source_associate_key});
        if(result?.linked!==true)throw new Error('Invalid online associate response');
        await run("UPDATE online_associate_links SET sync_status='active' WHERE associate_id=? AND online_username=?",[row.associate_id,row.online_username]);
      }
    } finally {associateLinksRunning=false;}
  }
  async function flushCollectorProvision() {
    if (!onlineAllowed()) return;
    if (!collectorProvision || !registered) return;
    if (provisionRun) return provisionRun;
    provisionRun = provisionPendingCollectors();
    try { return await provisionRun; } finally { provisionRun = null; }
  }
  async function provisionPendingCollectors() {
    try {
      const settings = await get(`SELECT online_ids_enabled,
        (SELECT sent_online_ids_enabled FROM cloud_bill_profile_state WHERE id=1) AS synced
        FROM business_settings WHERE id=1`);
      if (!settings || Number(settings.online_ids_enabled) === 0) {
        collectorProvisionError = 'Online IDs are off in Business Settings.';
        return;
      }
      // A newly linked lab starts with sign-in disabled. Wait for the website
      // to acknowledge the setting before marking any queued IDs as active.
      if (settings.synced !== 1) {
        const profile = await (initialProfileSync || flushBillProfile());
        if (!profile.synced || !profile.onlineIdsEnabled) {
          collectorProvisionError = 'Waiting for the website to receive the Online IDs setting. The server will retry.';
          return;
        }
      }
      if (stopped) return;
      const result = await collectorProvision.flush();
      // A submitted approval request is normal. Only sync problems need
      // attention at the lab. The website owner receives the approval notice.
      if (!result.busy) collectorProvisionError = result.conflicts ? 'A collector username requires review.' : '';
    } catch (error) {
      collectorProvisionError = error.status === 403
        ? 'The website denied online activation for this lab. Check the lab status with the platform owner.'
        : 'Collector activation could not connect. The server will retry.';
    }
  }
  async function flushStaff() {
    if (!onlineAllowed()) return;
    if (!staffImporter || !staffPusher || !registered || staffRunning) return;
    staffRunning = true;
    let errorMessage = '';
    try {
      try {
        const pushed = await staffPusher.flush();
        if (pushed.sent) staffLastSyncedAt = new Date().toISOString();
        if (pushed.needsReview) errorMessage = 'Some accounts need administrator review before synchronization.';
        else if (pushed.needsPassword) errorMessage = `${pushed.needsPassword} account(s) need a password update or local sign-in before online activation.`;
      } catch (error) {
        errorMessage = error?.code === 'username_conflict' ? 'A username is already used by another online account. Rename it before synchronization.'
          : error?.code === 'revision_conflict' ? 'An account has conflicting changes and needs review before synchronization.'
            : 'An account could not be sent to the website; it remains queued for retry.';
      }
      try {
        const pulled = await staffImporter.flush();
        if (pulled.applied) staffLastSyncedAt = new Date().toISOString();
      } catch (error) {
        errorMessage = /Username conflict/.test(String(error?.message))
          ? 'An online username conflicts with a local account. Rename one account before retrying.'
          : /conflict review|linking review/.test(String(error?.message))
            ? 'An account has conflicting changes and needs review before syncing.'
            : 'An online account could not be imported; it remains queued for retry.';
      }
      staffError = errorMessage;
    } finally {staffRunning = false;}
  }
  async function flushBookings() {
    if (!onlineAllowed()) return;
    if (!bookingImporter || !registered) return;
    try {
      const result = await bookingImporter.flush();
      if (result.applied) bookingsLastSyncedAt = new Date().toISOString();
      bookingsError = '';
    } catch (_error) { bookingsError = 'An online booking could not be imported. It remains queued for review and retry.'; }
  }
  async function flushCollectionRequests() {
    if (!onlineAllowed()) return;
    if (!collectionRequests || !registered) return;
    try { await collectionRequests.flush(); } catch (error) { onError(error); }
  }
  async function flushCatalogue() {
    if (!onlineAllowed()) return;
    if (!catalogue || !registered) return;
    try {
      const result = await catalogue.flush();
      if (result.sent) catalogueLastSyncedAt = new Date().toISOString();
      catalogueError = result.configured === false ? 'Set the default home collection fee in business settings.' : '';
    } catch (error) {
      catalogueError = /HTTP 409/.test(String(error?.message))
        ? 'The cloud catalogue is newer than this database. Check for a restored backup.'
        : 'Catalogue synchronization failed; it will retry.';
    }
  }
  async function flushBillProfile() {
    if (!onlineAllowed()) return {synced:false};
    if (!billProfile || !registered) return {synced:false};
    try { const result=await billProfile.flush();return {synced:result.sent===true || result.unchanged===true,onlineIdsEnabled:result.onlineIdsEnabled}; }
    catch (_error) { return {synced:false}; /* Retried on the next interval. */ }
  }
  async function flushMonitoring() {
    if (!onlineAllowed()) return;
    if (!monitoring || !registered) return;
    try {
      const result = await monitoring.flush();
      if (result.sent) { monitoringLastSyncedAt = new Date().toISOString(); monitoringError = ''; }
    } catch (error) {
      monitoringError = /HTTP 409/.test(String(error?.message))
        ? 'Monitoring data conflicts with a newer cloud version. Check for a restored backup.'
        : /HTTP 403/.test(String(error?.message))
          ? 'This lab is not enabled for cloud monitoring.'
          : 'Monitoring could not sync; it will retry.';
    }
  }
  const recordError = (error) => {
    lastError = Number.isSafeInteger(error?.remoteRevision)
      ? 'A cloud record is newer than this database. Check any restored backup before resolving the conflict.'
      : /HTTP 413/.test(String(error?.message)) ? 'A report is too large to sync.' : 'Connection or synchronization failed. The app will retry.';
    onError(error);
  };
  const pump = createCloudSyncPump({ queue, buildSnapshot: (id, revision) => builder(id, revision, base.origin), sendSnapshot: sync.sendSnapshot, onError: recordError });
  function startQueues() {
    if (monitoring && !monitoringStarted) { monitoringStarted = true; flushMonitoring(); }
    if (catalogue && !catalogueStarted) { catalogueStarted = true; flushCatalogue(); }
    if (billProfile && !billProfileStarted) {
      billProfileStarted = true;
      initialProfileSync = flushBillProfile().finally(() => { initialProfileSync = null; });
    }
    if (bookingImporter && !bookingsStarted) { bookingsStarted = true; flushBookings(); }
    if (collectionRequests && !collectionRequestsStarted) { collectionRequestsStarted = true; flushCollectionRequests(); }
    if (staffImporter && !staffStarted) { staffStarted = true; flushStaff(); }
    if (collectorProvision && !collectorProvisionStarted) { collectorProvisionStarted = true; flushCollectorProvision(); }
    if (collectorLinkTransport) flushAssociateLinks().catch(onError);
  }
  async function flush() {
    if (running) return { busy: true, sent: 0, failed: 0, revoked: 0 };
    running = true;
    let revoked = 0;
    let revocationFailed = false;
    try {
      let enrollmentResult;
      if (!registered) {
        const business = licenseStatus ? await get('SELECT business_name FROM business_settings WHERE id=1') : null;
        enrollmentResult = await enrollment.enroll(!managementReady,licenseStatus ? {name:business?.business_name,requiresPairing:true} : {});
        registered = true;
      }
      if (licenseStatus && !licenseStatus().writable) return {sent:0,failed:0,revoked:0};
      if (syncRetirements) syncRetirements().catch(onError);
      if (managementReady && onlineAllowed()) startQueues();
      else checkLabLink(false, enrollmentResult).catch(onError);
      for (const item of await queue.pendingRevocations()) {
        try { await revoke.revoke(item.token); await queue.acknowledgeRevocation(item.token); revoked += 1; }
        catch (error) { revocationFailed = true; await queue.retryRevocation(item.token, item.attempts); recordError(error); }
      }
      const result = await pump.flush();
      if (result.sent || revoked) lastSyncedAt = new Date().toISOString();
      const failedUploads = await get('SELECT COUNT(*) AS count FROM cloud_sync_queue WHERE visit_id > ? AND dirty = 1 AND attempts > 0', [startAfterVisitId]);
      const pendingRemovals = await get('SELECT COUNT(*) AS count FROM cloud_sync_revocations');
      if (!result.failed && !revocationFailed && !failedUploads.count && !pendingRemovals.count) lastError = '';
      return { ...result, revoked };
    } catch (error) {
      recordError(error);
      throw error;
    } finally { running = false; }
  }
  let monitoringTimer;
  let catalogueTimer;
  let bookingsTimer;
  let staffTimer;
  let collectorProvisionTimer;
  async function initializeManagement() {
    if (enableManagementMonitoring) {
      const transport = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/monitoring/${labId}` });
      monitoring = createCloudMonitoringSync({ run, get, sendSnapshot: transport.sendSnapshot });
      await monitoring.initialize();
      // Keep monitoring retries separate from the patient-report queue.
      const catalogueTransport = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/collector-catalogue/${labId}` });
      const read = readQueue || ((work) => work({ get, all }));
      const profileTransport = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/bill-profile/${labId}` });
      billProfile=createCloudBillProfileSync({run,get,sendProfile:profileTransport.putSnapshot,readProfile:()=>read(async reader=>{
        const row=await reader.get('SELECT business_name,address,phone,email,registration_no,business_opening_time,business_closing_time,business_logo_data_url,online_ids_enabled FROM business_settings WHERE id=1');
        if (!row) return null;
        return {businessName:row.business_name||'Your Diagnostic Centre',address:row.address||'',phone:row.phone||'',email:row.email||'',registrationNo:row.registration_no||'',businessOpeningTime:row.business_opening_time||'',businessClosingTime:row.business_closing_time||'',businessLogoDataUrl:row.business_logo_data_url||null,supportsOnlinePortalToken:true,supportsShortOnlineIds:true,onlineIdsEnabled:Number(row.online_ids_enabled)!==0};
      })});
      await billProfile.initialize();
      catalogue = createCloudCatalogueSync({ run, get, sendSnapshot: catalogueTransport.putSnapshot, readCatalogue: () => read(async (reader) => {
        const settings = await reader.get('SELECT collection_fee_paise FROM collector_settings WHERE id = 1');
        // Bundles need component-aware pricing and assignment; exclude them until
        // their online booking representation can preserve both correctly.
        const tests = await reader.all(`SELECT id, name, code, price FROM tests t WHERE active = 1
          AND NOT EXISTS (SELECT 1 FROM test_bundle_items b WHERE b.bundle_test_id = t.id) ORDER BY id`);
        if (tests.length > 1500) throw new Error('Catalogue exceeds supported size');
        const items = tests.map(test => {
          const price = Number(test.price);
          const paise = Math.round(price * 100);
          if (!Number.isSafeInteger(test.id) || test.id < 1 || typeof test.name !== 'string' || !test.name.trim()
            || test.name.length > 200 || !Number.isFinite(price) || price < 0 || !Number.isSafeInteger(paise)
            || paise > 100000000000 || Math.abs(price * 100 - paise) > 0.00001) throw new Error('Invalid test price or catalogue entry');
          const code=String(test.code||'');
          if (code.length>100) throw new Error('Invalid test code');
          return { testKey: `test_${test.id}`, name: test.name.trim(), code, pricePaise: paise };
        });
        // The collector enters the actual fee for each visit. A missing lab
        // default must not block catalogue synchronization.
        return { collectionFeePaise: settings?.collection_fee_paise ?? 0, items };
      }) });
      await catalogue.initialize();
      monitoringTimer = setInterval(() => { flushMonitoring(); }, 5 * 60 * 1000);
      monitoringTimer.unref?.();
      billProfileTimer = setInterval(() => { flushBillProfile(); }, 5 * 60 * 1000);
      billProfileTimer.unref?.();
      catalogueTimer = setInterval(() => { flushCatalogue(); }, 5 * 60 * 1000);
      catalogueTimer.unref?.();
      collectorLinkTransport = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/collector-link/${labId}` });
      syncRetirements=require('./onlineRetirement').createRetirementSync({get,all,run,transaction,send:collectorLinkTransport.linkCollector});
    }
    if (enableCollectorBookings) {
      try {
        if (!enableManagementMonitoring) throw new Error('Collector bookings require management synchronization');
        const transport=createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/collector-bookings/${labId}` });
        bookingImporter=await createCloudBookingImportService({databasePath:require('../db/connection').getDatabasePath(),labId,transport,
          afterCommit:async token=>{
            require('../utils/patientPortal').addCloudPatientPortalToken(token);
            require('./cloudSyncNotifier').notifyCloudSync();
          }});
        bookingsTimer=setInterval(()=>{flushBookings();},30000);
        bookingsTimer.unref?.();
      } catch (error) { bookingsError='Online booking import could not start.'; onError(error); }
      try {
        collectionRequests=await createCloudCollectionRequestService({databasePath:require('../db/connection').getDatabasePath(),
          transport:createCloudSyncTransport({...opts,endpoint:`${base.origin}/internal/collection-requests/${labId}`}),
          rosterTransport:createCloudSyncTransport({...opts,endpoint:`${base.origin}/internal/collection-assignees/${labId}`})});
        collectionRequestsTimer=setInterval(()=>{flushCollectionRequests();},30000);
        collectionRequestsTimer.unref?.();
      } catch (error) { onError(error); }
    }
    if (enableCollectorProvision && enableManagementMonitoring) {
      const transport=createCloudSyncTransport({...opts,endpoint:`${base.origin}/internal/collector-provision/${labId}`});
      const read=readQueue || (work=>work({all}));
      associateTransport=transport;
      collectorProvision=createCloudCollectorProvision({all:(sql,params)=>read(reader=>reader.all(sql,params)),run,transport});
      collectorProvisionTimer=setInterval(()=>{flushCollectorProvision();flushAssociateLinks().catch(onError);},30000);
      collectorProvisionTimer.unref?.();
    }
    if (enableStaffSync) {
      try {
        if (!enableManagementMonitoring) throw new Error('Staff synchronization requires management synchronization');
        staffIdentity = createCloudStaffIdentity({ run, get });
        await staffIdentity.initialize();
        staffIdentityTransport = createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/staff-preflight/${labId}` });
        const transport=createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/staff-accounts/${labId}` });
        staffImporter=await createCloudStaffImportService({databasePath:require('../db/connection').getDatabasePath(),transport,
          invalidate:require('./authService').invalidateUserSessions});
        const pushTransport=createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/staff-push/${labId}` });
        const revokeTransport=createCloudSyncTransport({ ...opts, endpoint: `${base.origin}/internal/staff-revoke/${labId}` });
        staffPusher=await createCloudStaffPushService({databasePath:require('../db/connection').getDatabasePath(),transport:pushTransport,revokeTransport});
        staffTimer=setInterval(()=>{flushStaff();},30000);
        staffTimer.unref?.();
      } catch (error) { if(staffImporter) await staffImporter.close(); staffImporter=null; staffError='Online account synchronization could not start.'; onError(error); }
    }
  }
  if (!discoverLabLink) await initializeManagement();
  const timer = setInterval(() => { flush().catch(onError); }, intervalMs);
  timer.unref?.();
  const visits = await all('SELECT patient_portal_token FROM visits WHERE id > ? AND patient_portal_token IS NOT NULL', [startAfterVisitId]);
  async function status() {
    const uploads = await get('SELECT COUNT(*) AS count FROM cloud_sync_queue WHERE visit_id > ? AND dirty = 1', [startAfterVisitId]);
    const removals = await get('SELECT COUNT(*) AS count FROM cloud_sync_revocations');
    return { enabled: true, labId, connected: registered, pendingUploads: uploads.count, pendingRemovals: removals.count, lastSyncedAt, message: lastError,
      ...(monitoring ? { monitoring: { lastSyncedAt: monitoringLastSyncedAt, message: monitoringError } } : {}),
      ...(catalogue ? { catalogue: { lastSyncedAt: catalogueLastSyncedAt, message: catalogueError } } : {}),
      ...(enableCollectorBookings ? { collectorBookings: { lastSyncedAt: bookingsLastSyncedAt, message: bookingsError } } : {}),
      collectorProvision: { message: activationMessage() },
      ...(enableStaffSync ? { staff: { lastSyncedAt: staffLastSyncedAt, message: staffError } } : {}) };
  }
  async function retryNow() {
    await run('UPDATE cloud_sync_queue SET next_attempt_at = 0 WHERE visit_id > ? AND dirty = 1', [startAfterVisitId]);
    await run('UPDATE cloud_sync_revocations SET next_attempt_at = 0');
    const result = await flush();
    await checkLabLink(true);
    await Promise.all([flushMonitoring(), flushCatalogue(), flushBillProfile(), flushBookings(), flushCollectionRequests(), flushStaff(), flushCollectorProvision(),flushAssociateLinks()]);
    return result;
  }
  const publishSamplePreview = createCloudSamplePreviewPublisher({ baseUrl: base.origin, credential,
    enroll: () => enrollment.enroll(), sendSnapshot: sync.sendSnapshot });
  async function checkStaffIdentity(userId) {
    if (!staffIdentity || !staffIdentityTransport) throw new Error('Cloud staff account setup is not enabled');
    if (!registered) { await enrollment.enroll(); registered = true; }
    const identity = await staffIdentity.describe(userId);
    if (!identity) { const error = new Error('Employee not found'); error.statusCode = 404; throw error; }
    if (identity.status !== 'ready') return { status: identity.status };
    const result = await staffIdentityTransport.checkIdentity({ sourceUserKey: identity.sourceUserKey, username: identity.username });
    if (!result || !['available', 'linked', 'username_conflict'].includes(result.status)) throw new Error('Invalid cloud identity response');
    return { status: result.status };
  }
  async function linkOnlineCollector(userId) {
    if (!onlineAllowed()) throw new Error('Online collections are not licensed');
    if (!collectorLinkTransport) throw new Error('Cloud collector setup is not enabled');
    if (!registered) { await enrollment.enroll(); registered = true; }
    const collector = await get(`SELECT s.collector_username,c.source_associate_key FROM staff_collector_links s
      JOIN cloud_collector_identity c ON c.associate_id=s.associate_id JOIN associates a ON a.id=s.associate_id
      WHERE s.staff_user_id=? AND a.active=1`, [userId]);
    if (!collector) { const error=new Error('No active collector is linked to this employee'); error.statusCode=404; throw error; }
    const result = await collectorLinkTransport.linkCollector({collectorUsername:collector.collector_username,sourceAssociateKey:collector.source_associate_key});
    if (result?.linked !== true) throw new Error('Invalid cloud collector response');
    return {linked:true};
  }
  function managementMethods() {
    return {
      ...(staffIdentity ? { checkStaffIdentity } : {}),
      ...(collectionRequests ? { retryCollectionRequests:flushCollectionRequests } : {}),
      ...(collectorLinkTransport ? { linkOnlineCollector, retryRetirements:()=>syncRetirements(true), retryAssociateLinks:flushAssociateLinks } : {}),
      ...(staffPusher ? { managedStaffPasswords:true, retryStaffSync:flushStaff } : {}),
    };
  }
  const service = { flush, retryNow, status, publishSamplePreview, startSamplePreview: publishSamplePreview.start,
    samplePreviewStatus: publishSamplePreview.status, ...managementMethods(), activationMessage,
    ...(enableManagementMonitoring ? { retryBillProfile:async () => {
      await checkLabLink(true);
      const result = await flushBillProfile();
      if (result.synced && result.onlineIdsEnabled) flushCollectorProvision().catch(onError);
      return result;
    }} : {}),
    ...(enableCollectorProvision && enableManagementMonitoring ? { retryCollectorProvision:async () => {
      if (!registered) {
        try { await flush(); } catch { return; } // The offline request stays queued.
      }
      await checkLabLink(true);
      return flushCollectorProvision();
    }} : {}),
    stop: () => { stopped = true; clearInterval(timer); if (monitoringTimer) clearInterval(monitoringTimer); if (catalogueTimer) clearInterval(catalogueTimer); if (billProfileTimer) clearInterval(billProfileTimer); if (bookingsTimer) clearInterval(bookingsTimer); if (collectionRequestsTimer) clearInterval(collectionRequestsTimer); if (collectorProvisionTimer) clearInterval(collectorProvisionTimer); if (staffTimer) clearInterval(staffTimer); if (bookingImporter) bookingImporter.close(); if (collectionRequests) collectionRequests.close(); if (staffImporter) staffImporter.close(); if (staffPusher) staffPusher.close(); }, labId, startAfterVisitId, tokens: visits.map((visit) => visit.patient_portal_token) };
  return service;
}

module.exports = { startCloudSyncService };
