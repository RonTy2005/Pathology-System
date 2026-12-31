const express = require("express");
const { all, get, run, transaction } = require("../db/helpers");
const { hasPermission, allowPermissions, allowRoles } = require("../middleware/auth");
const { logAction } = require("../services/logService");
const { ACCESS_CONTROLS, PERMISSIONS, ROLES, isAdministrativeRole } = require("../config/constants");

const associateRouter = express.Router();

async function createLink(id,name,username,actorId) {
  const sourceKey=require('node:crypto').randomUUID();
  const auditUsername=`online_associate_${sourceKey.replace(/-/g,'')}`;
  const auditUser=await run("INSERT INTO users(username,password,role,full_name,permissions,access_controls,active,created_at) VALUES (?,?,'na',?,'[]','{}',0,CURRENT_TIMESTAMP)",[auditUsername,require('../services/authService').hashPassword(require('node:crypto').randomBytes(32).toString('hex')),`Online associate: ${name}`]);
  await run('INSERT INTO cloud_collector_identity(associate_id,source_associate_key) VALUES (?,?)',[id,sourceKey]);
  await run("INSERT INTO online_associate_links(associate_id,online_username,audit_user_id,sync_status) VALUES (?,?,?,'pending')",[id,username,auditUser.id]);
  await logAction({userId:actorId,action:'online_associate_link_requested',entityType:'associate',entityId:id,meta:{username:username}});
}

function rejectSetup(message,statusCode=400) {
  throw Object.assign(new Error(message),{statusCode});
}

async function prepareOnline(req,type,name) {
  const setup=req.body.onlineAccount;
  if (setup === undefined) return null;
  if (!hasPermission(req.user,PERMISSIONS.MANAGE_ASSOCIATES)) rejectSetup('Associate management permission required.',403);
  if (type !== 'partner' || !name?.trim() || name.length>150) rejectSetup('Enter an associate name of up to 150 characters.');
  const username=typeof setup?.username==='string' ? setup.username.trim() : '';
  const previousUsername=req.method==='PATCH' && typeof setup?.previousUsername==='string' ? setup.previousUsername : '';
  const keep=previousUsername && (setup.password==='' || setup.password===undefined);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(username) || (!keep && (typeof setup.password!=='string' || setup.password.length<4 || setup.password.length>128)))
    rejectSetup('Enter a valid online ID and a password of 4 to 128 characters.');
  return {username,previousUsername,hash:keep ? null : await require('../services/managedPassword').hashManagedPasswordAsync(setup.password)};
}

async function queueAccount(id,name,setup,actorId) {
  const {username,hash}=setup;
  const prior=await get(`SELECT l.associate_id,l.online_username,r.status FROM online_associate_links l
    LEFT JOIN associate_online_requests r USING(associate_id) WHERE l.associate_id=?`,[id]);
  if (setup.previousUsername && (!prior || prior.online_username!==setup.previousUsername || prior.status==='conflict'))
    rejectSetup('Online ID changed. Reload the associate and retry.',409);
  if (!setup.previousUsername && prior && prior.status!=='conflict') rejectSetup('This associate already has an online ID.',409);
  if (await get(`SELECT 1 FROM online_associate_links WHERE online_username=? COLLATE NOCASE AND associate_id<>?
    UNION ALL SELECT 1 FROM staff_collector_links WHERE collector_username=? COLLATE NOCASE
    UNION ALL SELECT 1 FROM associate_login_changes WHERE username=? COLLATE NOCASE AND associate_id<>?
    UNION ALL SELECT 1 FROM online_collection_assignees WHERE username=? COLLATE NOCASE AND username<>? COLLATE NOCASE`,
    [username,id,username,username,id,username,setup.previousUsername]))
    rejectSetup('This online ID is already in use.',409);
  if (setup.previousUsername) {
    const change=await run(`INSERT INTO associate_login_changes(associate_id,request_id,username,password_hash)
      VALUES (?,?,?,?) ON CONFLICT(associate_id) DO UPDATE SET request_id=excluded.request_id,
      username=excluded.username,password_hash=excluded.password_hash,conflict=0 WHERE associate_login_changes.conflict=1`,
      [id,require('node:crypto').randomUUID(),username,hash]);
    if (!change.changes) rejectSetup('Another login change is pending. Wait for synchronization and reopen Edit.',409);
    await logAction({userId:actorId,action:'associate_login_update_requested',entityType:'associate',entityId:id,meta:{username,passwordChanged:!!hash}});
    return;
  }
  if (prior) {
    await run('UPDATE online_associate_links SET online_username=? WHERE associate_id=?',[username,id]);
    await run("UPDATE associate_online_requests SET password_hash=?,status='pending' WHERE associate_id=?",[hash,id]);
  } else {
    await createLink(id,name,username,actorId);
    await run('INSERT INTO associate_online_requests(associate_id,password_hash) VALUES (?,?)',[id,hash]);
  }
}

function retryOnline() {
  require('../services/cloudSyncRuntime').getCloudSyncService()?.retryAssociateLinks?.().catch(()=>{});
}

associateRouter.post('/:id/link-online',allowPermissions(PERMISSIONS.MANAGE_ASSOCIATES),async(req,res,next)=>{
  try {
    const id=Number(req.params.id),username=String(req.body?.username||'').trim();
    if(!Number.isSafeInteger(id) || id<1 || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(username))return res.status(400).json({message:'Enter a valid online associate username.'});
    const person=await get("SELECT id,name FROM associates WHERE id=? AND active=1 AND associate_type='partner'",[id]);
    const online=await get("SELECT username FROM online_collection_assignees WHERE username=? COLLATE NOCASE AND role='associate'",[username]);
    if(!person || !online)return res.status(404).json({message:'Active associate or online associate account not found. Synchronize and try again.'});
    const existing=await get('SELECT online_username,sync_status FROM online_associate_links WHERE associate_id=?',[id]);
    if(existing && existing.online_username.toLowerCase()!==online.username.toLowerCase())return res.status(409).json({message:'This associate is already linked to another online account.'});
    if(!existing) await transaction(()=>createLink(id,person.name,online.username,req.user.id));
    const sync=require('../services/cloudSyncRuntime').getCloudSyncService();
    if(sync?.retryAssociateLinks)await sync.retryAssociateLinks().catch(()=>{});
    const saved=await get('SELECT sync_status FROM online_associate_links WHERE associate_id=?',[id]);
    res.json({linked:saved?.sync_status==='active'});
  }catch(error){if(/UNIQUE constraint failed/.test(String(error.message)))return res.status(409).json({message:'That account or associate is already linked.'});next(error);}
});

associateRouter.get("/", async (req, res, next) => {
  try {
    const query = `%${req.query.query || ""}%`;
    const includeInactive = isAdministrativeRole(req.user.role) && req.query.includeInactive === "1";
    const associates = await all(
      `
      SELECT *
      FROM associates
      WHERE (? = 1 OR active = 1)
        AND (
          name LIKE ?
          OR associate_code LIKE ?
          OR COALESCE(phone, '') LIKE ?
          OR COALESCE(notes, '') LIKE ?
        )
      ORDER BY name ASC
      `,
      [includeInactive ? 1 : 0, query, query, query, query]
    );

    if (req.query.setup==='1' && hasPermission(req.user,PERMISSIONS.MANAGE_ASSOCIATES)) {
      const links=await all(`SELECT l.associate_id,l.online_username,
        CASE WHEN e.conflict=0 THEN e.username END AS requested_username,
        CASE WHEN e.conflict=1 THEN 'Login change rejected. Edit to retry.'
          WHEN e.request_id IS NOT NULL THEN 'Login change pending' ELSE COALESCE(r.status,l.sync_status) END AS online_status
        FROM online_associate_links l LEFT JOIN associate_online_requests r USING(associate_id)
        LEFT JOIN associate_login_changes e USING(associate_id)`);
      const byId=new Map(links.map(link=>[link.associate_id,link]));
      for (const item of associates) Object.assign(item,byId.get(item.id));
    }
    res.json({
      associates,
      directOption: {
        associate_code: "DIRECT",
        name: "Direct at lab",
        associate_type: "direct",
      },
    });
  } catch (error) {
    next(error);
  }
});

associateRouter.post("/", async (req, res, next) => {
    try {
      if (!req.user.accessControls?.[ACCESS_CONTROLS.ADD_ASSOCIATE]) {
        return res.status(403).json({ message: "Associate entry is disabled for this user" });
      }

      const { name, associateType, phone, notes, commissionPercent } = req.body;
      let { associateCode } = req.body;
      if ((associateType || 'collector') === 'collector' && Number(commissionPercent || 0) !== 0) {
        return res.status(400).json({ message: 'Collectors use a collection fee and cannot have a commission. Use an associate or partner record for commission.' });
      }

      const setup=await prepareOnline(req,associateType,name);
      const associate=await transaction(async()=>{
        if (!associateCode) {
          const latest = await get(`SELECT id FROM associates ORDER BY id DESC LIMIT 1`);
          const nextId = (latest?.id || 0) + 1;
          associateCode = `ASC-${String(nextId).padStart(4, "0")}`;
        }
        const created = await run(
          `INSERT INTO associates (associate_code, name, associate_type, phone, commission_percent, notes, active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)`,
          [associateCode, name, associateType || "collector", phone || null, Number(commissionPercent || 0), notes || null]
        );
        if (setup) await queueAccount(created.id,name,setup,req.user.id);

        await logAction({
          userId: req.user.id,
          action: "associate_create",
          entityType: "associate",
          entityId: created.id,
          meta: { name, associateCode },
        });

        return get("SELECT * FROM associates WHERE id = ?", [created.id]);
      });
      if (setup) retryOnline();
      res.status(201).json({ associate });
    } catch (error) {
      if (error.message.includes("UNIQUE")) {
        return res.status(400).json({ message: "Associate code already exists" });
      }
      next(error);
    }
  }
);

associateRouter.patch(
  "/:id",
  allowPermissions(PERMISSIONS.MANAGE_ASSOCIATES),
  async (req, res, next) => {
    try {
      // A delegated editor must not be able to bypass the restricted deactivation route.
      if (Object.prototype.hasOwnProperty.call(req.body, 'active')
          && !isAdministrativeRole(req.user.role) && req.user.role !== ROLES.MANAGER) {
        return res.status(403).json({ message: "Only admins and managers can change an associate's active status." });
      }
      const current=await get('SELECT name,associate_type,commission_percent FROM associates WHERE id=?',[req.params.id]);
      if (!current) return res.status(404).json({message:'Associate not found'});
      const nextType=req.body.associateType || current.associate_type;
      const hasCommission=Object.prototype.hasOwnProperty.call(req.body,'commissionPercent');
      const nextCommission=hasCommission ? Number(req.body.commissionPercent || 0) : Number(current.commission_percent || 0);
      if (nextType==='collector' && nextCommission!==0 && (hasCommission || current.associate_type!=='collector')) {
        return res.status(400).json({message:'Collectors use a collection fee. Set commission to zero before changing this record to a collector.'});
      }
      const setup=await prepareOnline(req,nextType,req.body.name ?? current.name);
      await transaction(async()=>{
        if (nextType!=='partner' && await get('SELECT 1 FROM online_associate_links WHERE associate_id=?',[req.params.id]))
          rejectSetup('A linked associate cannot be changed to a collector.',409);
        await run(
          `UPDATE associates
           SET associate_code = COALESCE(?, associate_code),
               name = COALESCE(?, name),
               associate_type = COALESCE(?, associate_type),
               phone = ?,
               commission_percent = COALESCE(?, commission_percent),
               notes = ?,
               active = COALESCE(?, active)
           WHERE id = ?`,
          [
            req.body.associateCode || null,
            req.body.name,
            req.body.associateType,
            req.body.phone || null,
            Object.prototype.hasOwnProperty.call(req.body, "commissionPercent") ? Number(req.body.commissionPercent || 0) : null,
            req.body.notes || null,
            req.body.active,
            req.params.id,
          ]
        );

        await logAction({
          userId: req.user.id,
          action: "associate_update",
          entityType: "associate",
          entityId: req.params.id,
          meta: {...req.body,onlineAccount:undefined},
        });
        if (setup) await queueAccount(req.params.id,req.body.name ?? current.name,setup,req.user.id);
      });
      if (setup) retryOnline();

      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  }
);

associateRouter.delete("/:id", allowRoles(ROLES.ADMIN, ROLES.MANAGER), allowPermissions(PERMISSIONS.MANAGE_ASSOCIATES), async (req, res, next) => {
  try {
    const associateId = Number(req.params.id);
    if (!Number.isSafeInteger(associateId) || associateId < 1) return res.status(400).json({ message: "Invalid associate ID" });
    // Keep the identity for old visits, employee links and commission payments.
    const found = await transaction(async () => {
      const assoc = await get("SELECT name, associate_code, active FROM associates WHERE id = ?", [associateId]);
      if (!assoc) return false;
      await require('../services/onlineRetirement').retireLocal({get,run},associateId);
      if (!assoc.active) return true;
      await run("UPDATE associates SET active = 0 WHERE id = ?", [associateId]);
      await logAction({
        userId: req.user.id,
        action: "associate_deactivated",
        entityType: "associate",
        entityId: associateId,
        meta: { name: assoc.name, code: assoc.associate_code },
      });
      return true;
    });
    if (!found) return res.status(404).json({ message: "Associate not found" });
    const sync=require('../services/cloudSyncRuntime').getCloudSyncService();
    sync?.retryRetirements?.().catch(()=>{});
    res.json({ ok: true, active: false });
  } catch (error) {
    next(error);
  }
});

associateRouter.get("/:id/ledger", allowRoles(ROLES.ADMIN, ROLES.MANAGER), async (req, res, next) => {
  try {
    const associateId = req.params.id;
    const bills = await all(
      `
      SELECT 
        v.id, 
        v.bill_no, 
        v.created_at, 
        v.total, 
        v.subtotal,
        v.discount,
        a.commission_percent,
        ROUND(v.total * (100 - a.commission_percent) / 100, 2) AS lab_share
      FROM visits v
      JOIN associates a ON a.id = v.associate_id
      WHERE v.associate_id = ?
      ORDER BY v.created_at DESC
      `,
      [associateId]
    );

    const payments = await all(
      `
      SELECT p.*, u.full_name AS collector_name
      FROM associate_payments p
      LEFT JOIN users u ON u.id = p.created_by
      WHERE p.associate_id = ?
      ORDER BY p.payment_date DESC, p.id DESC
      `,
      [associateId]
    );

    const totalLabShare = bills.reduce((sum, b) => sum + b.lab_share, 0);
    const totalPaid = payments.reduce((sum, p) => sum + p.amount, 0);

    res.json({
      bills,
      payments,
      summary: {
        totalLabShare,
        totalPaid,
        balance: totalLabShare - totalPaid
      }
    });
  } catch (error) {
    next(error);
  }
});

associateRouter.post("/:id/payments", allowRoles(ROLES.ADMIN, ROLES.MANAGER), async (req, res, next) => {
  try {
    const { amount, paymentDate, paymentMode, notes } = req.body;
    const associateId = req.params.id;

    const created = await run(
      `INSERT INTO associate_payments (associate_id, payment_date, amount, payment_mode, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [associateId, paymentDate, amount, paymentMode || 'cash', notes || null, req.user.id]
    );

    await logAction({
      userId: req.user.id,
      action: "associate_payment",
      entityType: "associate",
      entityId: associateId,
      meta: { amount, paymentDate },
    });

    res.status(201).json({ id: created.id });
  } catch (error) {
    next(error);
  }
});

module.exports = { associateRouter };
