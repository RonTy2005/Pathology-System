const { randomBytes } = require('node:crypto');
const { getOrCreateCloudInstallationIdentity } = require('./cloudInstallationIdentity');
const { createCloudSyncTransport } = require('./cloudSyncTransport');
const { verifyManagedLicense } = require('./managedLicenseService');

const day = milliseconds => new Date(milliseconds + 330 * 60000).toISOString().slice(0,10);
const failure = (message, statusCode=400) => Object.assign(new Error(message), {statusCode});

async function createInstallationLicense({get,run,portalUrl,fetchImpl,publicKey=require('../config/licensePublicKey'),now=Date.now}) {
  const {labId,credential} = await getOrCreateCloudInstallationIdentity({get,run});
  const endpoint = new URL('/internal/labs/'+labId,portalUrl).href;
  const transport = createCloudSyncTransport({endpoint:endpoint+'/license',credential,fetchImpl,timeoutMs:12000});
  const enrollment = createCloudSyncTransport({endpoint,credential,fetchImpl,timeoutMs:12000});
  await run('CREATE TABLE IF NOT EXISTS installation_license(id INTEGER PRIMARY KEY CHECK(id=1),token TEXT,last_day TEXT)');
  await run('INSERT OR IGNORE INTO installation_license(id) VALUES(1)');
  const row = await get('SELECT token,last_day FROM installation_license WHERE id=1');
  let grant = null, lastDay = row.last_day, pending = null;
  const verify = token => verifyManagedLicense(token,{publicKey,labId,managed:true,today:day(now()),lastSeenDate:lastDay});
  if (row.token) {
    try { grant = verify(row.token); } catch { /* Invalid grants never unlock the app. */ }
  }
  await run('CREATE TABLE IF NOT EXISTS registration_statement(id INTEGER PRIMARY KEY CHECK(id=1),details TEXT)');
  const meter=await require('./registrationMeter').createRegistrationMeter({run,get},grant?.plan==='forever_free');
  function status() {
    const today = [day(now()),lastDay || '',grant ? day(grant.checkedAt) : ''].sort().pop();
    const remaining = grant ? (Date.parse(grant.checkBy || grant.expiresOn)-Date.parse(today))/86400000 : 0;
    const overdue=!!grant?.dueBy && today>grant.dueBy;
    const mode = !grant ? 'unpaired' : grant.mode==='blocked' ? 'blocked' : today<grant.issuedOn ? 'scheduled'
      : overdue ? 'read_only' : remaining>=0 ? 'active' : remaining>=-7 ? 'grace' : 'read_only';
    const active = ['active','grace','read_only'].includes(mode);
    return {managed:true,labId,today,active,configured:!!grant,status:mode,daysRemaining:Math.max(0,remaining),
      plan:grant?.plan,overdue,dueBy:grant?.dueBy,checkBy:grant?.checkBy,issuedOn:grant?.issuedOn,expiresOn:grant?.expiresOn,checkedAt:grant?.checkedAt,
      writable:mode==='active'||mode==='grace',online:['growth','hybrid','forever_free'].includes(grant?.plan)};
  }
  async function rememberDay() {
    const today = status().today;
    if (grant && today!==lastDay) {
      await run('UPDATE installation_license SET last_day=? WHERE id=1 AND (last_day IS NULL OR last_day<?)',[today,today]);
      lastDay = today;
    }
  }
  async function synchronize(code) {
    await rememberDay();
    const nonce = randomBytes(16).toString('hex');
    const usage=await meter.pending();
    const payload = {nonce,...(usage.length?{usage}:{})};
    if (code !== undefined) {
      payload.code = String(code).toUpperCase().replace(/[\s-]/g,'');
      if (!/^[A-F0-9]{32}$/.test(payload.code)) throw failure('Enter the complete pairing code.');
    }
    let answer;
    try {
      // A manual check can recover an incomplete first enrollment without a restart.
      if (!grant && code===undefined) await enrollment.enroll(false,{requiresPairing:true});
      answer = await transport.checkLicense(payload);
    } catch (error) {
      if (error.status===403 && code!==undefined) throw failure('Check the pairing code and installation ID. The code may have expired or already been used.');
      throw failure('The licence service is unavailable. Check your connection and retry.',503);
    }
    if (!answer?.paired) {
      if (grant) {
        await run('UPDATE installation_license SET token=NULL,meter_key=NULL WHERE id=1');
        grant = null;
      }
      throw failure('This installation needs a pairing code.');
    }
    const next = verify(answer.token);
    if (next.nonce!==nonce || next.checkedAt < (grant?.checkedAt || 0)) throw failure('Invalid licence response.',502);
    const nextDay = [day(next.checkedAt),lastDay || ''].sort().pop();
    await run('UPDATE installation_license SET token=?,last_day=?,meter_key=? WHERE id=1',
      [answer.token,nextDay,next.plan==='forever_free'?meter.key:null]);
    grant = next;
    lastDay = nextDay;
    if(answer.billing)await run('INSERT OR REPLACE INTO registration_statement(id,details) VALUES (1,?)',[JSON.stringify(answer.billing)]);
    if(next.usageAccepted)await meter.acknowledge(usage);
    return status();
  }
  function refresh(code) {
    if (pending) return code === undefined ? pending : pending.catch(()=>{}).then(()=>refresh(code));
    pending = synchronize(code).finally(()=>{pending=null;});
    return pending;
  }
  async function registrationBilling() {
    const state=status();
    if(state.plan!=='forever_free' || !state.active)return {enabled:false};
    const saved=await get('SELECT details FROM registration_statement WHERE id=1');
    const counts=await get('SELECT COALESCE(SUM(registrations-uploaded),0) AS pending FROM registration_usage');
    return {...JSON.parse(saved?.details||'{}'),enabled:true,pending:counts.pending,checkedAt:state.checkedAt,
      checkBy:state.checkBy,readOnly:!state.writable,overdue:state.overdue};
  }
  async function submitPayment({amountPaise,method,paidOn,reference}) {
    const state=await refresh();
    if(state.plan!=='forever_free'||!state.active)throw failure('Registration payments unavailable.',403);
    try {
      const result=await enrollment.submitTransfer({amountPaise,method,paidOn,reference});
      if(!result?.submitted)throw Error();
    } catch(error){
      if(error.status===409)throw failure('Check for a duplicate reference or an amount above the balance after pending payments.',409);
      if(error.status===400)throw failure('Check the amount, payment date and transaction reference.',400);
      throw failure('Could not verify submission. Refresh payment history before retrying.',503);
    }
    await refresh().catch(()=>{});
    return {submitted:true};
  }
  function start() {
    const tick = () => { if (grant) refresh().catch(()=>{}); };
    tick();
    const timer = setInterval(tick,5*60000);
    timer.unref?.();
    return () => clearInterval(timer);
  }
  // QR-only enrollment remains possible before pairing. Never send a pairing
  // code to a different installation or include it in the local audit log.
  return {status,refresh,start,submitPayment,registrationBilling,enroll:()=>enrollment.enroll(false,{requiresPairing:true})};
}

function licenseGate(licence) {
  return (req,res,next) => {
    const state=licence.status();
    const path=req.path.toLowerCase().replace(/\/+$/,'');
    if (['/auth/login','/auth/logout','/auth/me','/settings/branding','/settings/subscription','/settings/subscription/pair'].includes(path)) return next();
    if (!state.active) return res.status(423).json({code:'SUBSCRIPTION_EXPIRED',message:state.status==='blocked'
      ? 'This lab is blocked. Contact the licence provider.' : 'Pair or renew this installation to continue.'});
    if(req.method==='POST' && ['/settings/registration-billing','/settings/registration-billing/refresh'].includes(path))return next();
    if (!state.writable && !['GET','HEAD','OPTIONS'].includes(req.method)) {
      return res.status(423).json({code:'LICENSE_READ_ONLY',message:state.overdue?'Registration charges are overdue. An administrator can open Registration payments.':state.checkBy?'Monthly check-in overdue. Connect the server to restore editing.':'The renewal grace period has ended. Existing records are read-only.'});
    }
    if (!state.online && /^\/(collection-requests|settings\/online-ids)(\/|$)/.test(path) && req.method!=='GET') {
      return res.status(403).json({message:'Online collections require Hybrid, Growth or Forever Free.'});
    }
    return next();
  };
}
module.exports = {createInstallationLicense,licenseGate};
