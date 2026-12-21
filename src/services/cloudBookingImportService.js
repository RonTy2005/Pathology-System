const sqlite3 = require('sqlite3');
const crypto = require('node:crypto');
const { createCloudBookingInbox } = require('./cloudBookingInbox');
const { createCloudBookingApplier } = require('./cloudBookingApply');
const { createCloudBookingPull } = require('./cloudBookingPull');
const { getImagingDepartmentForStudy } = require('./testAssignmentService');
const { forTechnician } = require('../../frontend/scripts/diagnostic-modalities');
const { ROLES } = require('../config/constants');
const { buildDateStamp, pad } = require('../utils/id');

// This connection owns each import transaction. It cannot accidentally join
// a registration or settings transaction on the application's connection.
async function createCloudBookingImportService({ databasePath, labId, transport, afterCommit }) {
  if (!databasePath || databasePath === ':memory:') throw new Error('Collector booking import requires a file database');
  const db = await new Promise((resolve,reject) => {
    const connection = new sqlite3.Database(databasePath, sqlite3.OPEN_READWRITE, error => error ? reject(error) : resolve(connection));
  });
  const run = (sql,args=[]) => new Promise((resolve,reject)=>db.run(sql,args,function(error){error?reject(error):resolve({id:this.lastID,changes:this.changes});}));
  const get = (sql,args=[]) => new Promise((resolve,reject)=>db.get(sql,args,(error,row)=>error?reject(error):resolve(row)));
  const all = (sql,args=[]) => new Promise((resolve,reject)=>db.all(sql,args,(error,rows)=>error?reject(error):resolve(rows)));
  const transaction = async work => {
    await run('BEGIN IMMEDIATE');
    try { const value=await work(); await run('COMMIT'); return value; }
    catch (error) { await run('ROLLBACK').catch(()=>{}); throw error; }
  };
  try {
    await run('PRAGMA busy_timeout = 2000');
    await run('PRAGMA foreign_keys = ON');
    const nextPatientCode = async () => {
      const stamp=buildDateStamp(new Date());
      const rows=await all('SELECT patient_code AS value FROM patients WHERE patient_code LIKE ? OR patient_code LIKE ?', [`${stamp}-%`,`PAT-${stamp}-%`]);
      const highest=rows.reduce((max,row)=>{const match=String(row.value||'').match(new RegExp(`^(?:PAT-)?${stamp}-(\\d+)$`));return match?Math.max(max,Number(match[1])):max;},0);
      return `${stamp}-${pad(highest+1)}`;
    };
    const assignTechnician = async (test,index) => {
      const modality=getImagingDepartmentForStudy(test.category,test.name);
      const candidates=modality
        ? (await all('SELECT id,role,diagnostic_modalities FROM users WHERE role IN (?,?) AND active=1 ORDER BY id',[modality.legacyRole,ROLES.DIAGNOSTIC_TECHNICIAN]))
          .filter(user=>forTechnician(user.role,user.diagnostic_modalities).includes(modality.key))
        : await all('SELECT id FROM users WHERE role=? AND active=1 ORDER BY id',[ROLES.BLOOD_SAMPLE_TECHNICIAN]);
      return candidates.length ? candidates[index % candidates.length].id : null;
    };
    const logAction = async ({userId,action,entityType,entityId,meta}) => run(
      'INSERT INTO logs(user_id,action,entity_type,entity_id,meta,created_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)',
      [userId,action,entityType,String(entityId),JSON.stringify(meta)]);
    const applyBooking=createCloudBookingApplier({run,get,nextPatientCode,assignTechnician,logAction,
      createToken:()=>crypto.randomBytes(32).toString('base64url')});
    const inbox=createCloudBookingInbox({expectedLabId:labId,run,get,transaction,applyBooking});
    await inbox.initialize();
    const pull=createCloudBookingPull({labId,inbox,receive:transport.receiveBooking,acknowledge:transport.acknowledgeBooking,
      afterApply:async result=>{
        const row=await get('SELECT v.patient_portal_token,p.patient_code FROM visits v JOIN patients p ON p.id=v.patient_id WHERE v.id=?',[result.visitId]);
        if (!row?.patient_portal_token) throw new Error('Imported visit has no portal token');
        await afterCommit(row.patient_portal_token);
        return {patientCode:row.patient_code};
      }});
    return { flush:pull.flush, close:()=>new Promise(resolve=>db.close(()=>resolve())) };
  } catch (error) {
    await new Promise(resolve=>db.close(()=>resolve()));
    throw error;
  }
}
module.exports = { createCloudBookingImportService };
