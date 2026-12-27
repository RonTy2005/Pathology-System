const express = require("express");
const { all, get, run, transaction } = require("../db/helpers");
const { allowPermissions, allowRoles } = require("../middleware/auth");
const { logAction } = require("../services/logService");
const { ACCESS_CONTROLS, PERMISSIONS, ROLES, isAdministrativeRole } = require("../config/constants");

const associateRouter = express.Router();

associateRouter.post('/:id/link-online',allowPermissions(PERMISSIONS.MANAGE_ASSOCIATES),async(req,res,next)=>{
  try {
    const id=Number(req.params.id),username=String(req.body?.username||'').trim();
    if(!Number.isSafeInteger(id) || id<1 || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(username))return res.status(400).json({message:'Enter a valid online associate username.'});
    const person=await get("SELECT id,name FROM associates WHERE id=? AND active=1 AND associate_type='partner'",[id]);
    const online=await get("SELECT username FROM online_collection_assignees WHERE username=? COLLATE NOCASE AND role='associate'",[username]);
    if(!person || !online)return res.status(404).json({message:'Active associate or online associate account not found. Synchronize and try again.'});
    const existing=await get('SELECT online_username,sync_status FROM online_associate_links WHERE associate_id=?',[id]);
    if(existing && existing.online_username.toLowerCase()!==online.username.toLowerCase())return res.status(409).json({message:'This associate is already linked to another online account.'});
    if(!existing)await transaction(async()=>{
      const sourceKey=require('node:crypto').randomUUID();
      const auditUsername=`online_associate_${sourceKey.replace(/-/g,'')}`;
      const auditUser=await run("INSERT INTO users(username,password,role,full_name,permissions,access_controls,active,created_at) VALUES (?,?,'na',?,'[]','{}',0,CURRENT_TIMESTAMP)",[auditUsername,require('../services/authService').hashPassword(require('node:crypto').randomBytes(32).toString('hex')),`Online associate: ${person.name}`]);
      await run('INSERT INTO cloud_collector_identity(associate_id,source_associate_key) VALUES (?,?)',[id,sourceKey]);
      await run("INSERT INTO online_associate_links(associate_id,online_username,audit_user_id,sync_status) VALUES (?,?,?,'pending')",[id,online.username,auditUser.id]);
      await logAction({userId:req.user.id,action:'online_associate_link_requested',entityType:'associate',entityId:id,meta:{username:online.username}});
    });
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
      const associate = await get("SELECT * FROM associates WHERE id = ?", [created.id]);

      await logAction({
        userId: req.user.id,
        action: "associate_create",
        entityType: "associate",
        entityId: created.id,
        meta: { name, associateCode },
      });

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
  allowRoles(ROLES.ADMIN, ROLES.MANAGER),
  allowPermissions(PERMISSIONS.MANAGE_ASSOCIATES),
  async (req, res, next) => {
    try {
      const current=await get('SELECT associate_type,commission_percent FROM associates WHERE id=?',[req.params.id]);
      if (!current) return res.status(404).json({message:'Associate not found'});
      const nextType=req.body.associateType || current.associate_type;
      const hasCommission=Object.prototype.hasOwnProperty.call(req.body,'commissionPercent');
      const nextCommission=hasCommission ? Number(req.body.commissionPercent || 0) : Number(current.commission_percent || 0);
      if (nextType==='collector' && nextCommission!==0 && (hasCommission || current.associate_type!=='collector')) {
        return res.status(400).json({message:'Collectors use a collection fee. Set commission to zero before changing this record to a collector.'});
      }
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
        meta: req.body,
      });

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
