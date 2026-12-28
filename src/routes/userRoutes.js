const express = require("express");
const { all, get, run, transaction } = require("../db/helpers");
const { allowPermissions } = require("../middleware/auth");
const { hashPassword, refreshUserSessions, invalidateUserSessions, normalizeAccessControls, normalizePermissions } = require("../services/authService");
const { logAction } = require("../services/logService");
const { DEFAULT_SUPERADMIN_USERNAME, PERMISSIONS, ROLES, isAdministrativeRole } = require("../config/constants");
const { forTechnician } = require("../../frontend/scripts/diagnostic-modalities");
const { hashManagedPasswordAsync } = require('../services/managedPassword');
const { linkStaffCollector, onlineIdInUse } = require('../services/staffCollectorLink');
const passwordVault = require('../services/userPasswordVault');

const userRouter = express.Router();
function staffSyncService() { return require('../services/cloudSyncRuntime').getCloudSyncService(); }
function notifyStaffSync() { const service=staffSyncService(); if (service?.retryStaffSync) service.retryStaffSync().catch(()=>{}); }
function notifyCollectorProvision() { const service=staffSyncService(); if (service?.retryCollectorProvision) service.retryCollectorProvision().catch(()=>{}); }

function isProtectedDefaultAdmin(user) {
  return user?.username === DEFAULT_SUPERADMIN_USERNAME;
}

function canRecoverUserCredentials(user) {
  return isProtectedDefaultAdmin(user);
}

function validateDiagnosticModalities(role, submitted, current) {
  if (role !== ROLES.DIAGNOSTIC_TECHNICIAN) return null;
  const selected = submitted === undefined && current
    ? forTechnician(current.role, current.diagnostic_modalities)
    : submitted;
  const modalities = forTechnician(role, selected);
  if (!Array.isArray(selected) || !modalities.length || modalities.length !== new Set(selected).size) {
    const error = new Error("Select at least one valid modality for the Other Technician account");
    error.statusCode = 400;
    throw error;
  }
  return JSON.stringify(modalities);
}

function assertDelegatedUserAccess(actor, role, permissions, accessControls, modalities, current = null) {
  if (isAdministrativeRole(actor.role)) return;
  const denied = () => { const error = new Error('You can manage only your own staff role or an unassigned role, and cannot grant access you do not have'); error.statusCode = 403; throw error; };
  if (current && ![actor.role, ROLES.NA].includes(current.role)) denied();
  if (![actor.role, ROLES.NA].includes(role)) denied();
  const ownPermissions = new Set(Array.isArray(actor.permissions) ? actor.permissions : []);
  if (permissions.some(permission => !ownPermissions.has(permission))) denied();
  if (Object.entries(accessControls).some(([key, allowed]) => allowed === true && actor.accessControls?.[key] !== true)) denied();
  if (role === ROLES.DIAGNOSTIC_TECHNICIAN) {
    const own = new Set(forTechnician(actor.role, actor.diagnosticModalities));
    if (forTechnician(role, modalities).some(modality => !own.has(modality))) denied();
  }
}

userRouter.use(allowPermissions(PERMISSIONS.MANAGE_USERS));
userRouter.use('/:id',async(req,res,next)=>{
  try {
    if(/^\d+$/.test(req.params.id) && await get("SELECT 1 FROM online_associate_links WHERE audit_user_id=? UNION ALL SELECT 1 FROM retired_online_links WHERE role='associate' AND user_id=?",[req.params.id,req.params.id]))return res.status(404).json({message:'User not found'});
    next();
  } catch(error){next(error);}
});

userRouter.post('/:id/reset-password', async (req, res, next) => {
  try {
    const id = Number(req.params.id), password = req.body?.password;
    if (!Number.isSafeInteger(id) || id < 1 || typeof password !== 'string' || password.length < 4 || password.length > 128)
      return res.status(400).json({message:'Enter a password of 4 to 128 characters.'});
    const user = await get('SELECT id, username, role FROM users WHERE id=?', [id]);
    if (!user) return res.status(404).json({message:'User not found'});
    if (user.role === ROLES.SUPERADMIN || isProtectedDefaultAdmin(user)) return res.status(403).json({message:'Superadmin passwords cannot be reset here.'});
    const hash = staffSyncService()?.managedStaffPasswords ? await hashManagedPasswordAsync(password) : hashPassword(password);
    await transaction(async () => {
      const updated = await run('UPDATE users SET password=?, password_changed_at=CURRENT_TIMESTAMP WHERE id=? AND role<>? AND username<>?', [hash,id,ROLES.SUPERADMIN,DEFAULT_SUPERADMIN_USERNAME]);
      if (!updated.changes) { const error=new Error('User no longer eligible for reset'); error.statusCode=409; throw error; }
      await passwordVault.save(run,id,hash,password);
      await invalidateUserSessions(id);
      await logAction({userId:req.user.id,action:'user_password_reset',entityType:'user',entityId:id});
    });
    notifyStaffSync();
    res.json({ok:true});
  } catch (error) { next(error); }
});

userRouter.get('/:id/reveal-password', async (req,res,next) => {
  try {
    const id=Number(req.params.id);
    if (!Number.isSafeInteger(id) || id<1) return res.status(400).json({message:'Invalid user'});
    const user=await get('SELECT id,role,username FROM users WHERE id=?',[id]);
    if (!user) return res.status(404).json({message:'User not found'});
    if (user.role===ROLES.SUPERADMIN || isProtectedDefaultAdmin(user)) return res.status(403).json({message:'Superadmin passwords cannot be displayed.'});
    const stored=await get('SELECT v.encrypted_password FROM user_password_vault v JOIN users u ON u.id=v.user_id AND u.password=v.password_hash WHERE v.user_id=?',[id]);
    res.set('Cache-Control','no-store');
    if (!stored) return res.json({available:false});
    let password; try { password=passwordVault.unseal(id,stored.encrypted_password); }
    catch { return res.status(409).json({message:'Password is unavailable. Set a new password to enable viewing.'}); }
    await logAction({userId:req.user.id,action:'user_password_viewed',entityType:'user',entityId:id});
    return res.json({available:true,password});
  } catch(error) { next(error); }
});

userRouter.post('/collector-activation/retry', async (_req, res, next) => {
  try {
    const service = staffSyncService();
    if (!service?.retryCollectorProvision) return res.status(503).json({ message: 'Online activation is unavailable on this server.' });
    await service.retryCollectorProvision();
    res.json({ checked: true });
  } catch (error) { next(error); }
});

userRouter.get("/", async (_req, res, next) => {
  try {
    const users = await all(
`SELECT u.id,u.username,u.role,u.full_name,u.employee_code,u.joining_date,u.employment_title,u.permissions,u.access_controls,u.diagnostic_modalities,u.profile_image,u.id_card_updated_at,u.active,u.created_at,
        s.collector_username,CASE WHEN s.staff_user_id IS NULL THEN NULL WHEN a.active=0 THEN 'inactive in lab' ELSE COALESCE(r.status,'pending') END AS collector_online_status
       FROM users u LEFT JOIN staff_collector_links s ON s.staff_user_id=u.id
       LEFT JOIN associates a ON a.id=s.associate_id
       LEFT JOIN collector_online_requests r ON r.staff_user_id=u.id
       WHERE NOT EXISTS (SELECT 1 FROM online_associate_links o WHERE o.audit_user_id=u.id)
       AND NOT EXISTS (SELECT 1 FROM retired_online_links t WHERE t.user_id=u.id AND t.role='associate')
       ORDER BY u.created_at DESC`
    );
    const pending = users.some(user => user.active && user.collector_online_status === 'pending');
    let activationMessage = '';
    if (pending) {
      const settings = await get('SELECT online_ids_enabled FROM business_settings WHERE id=1');
      activationMessage = Number(settings?.online_ids_enabled) === 0 ? 'Online IDs are off in Business Settings.'
        : staffSyncService()?.activationMessage?.() ?? 'Cloud activation is unavailable on this server.';
    }
    res.json({
      activationMessage,
      users: users.map((user) => ({
        id: user.id,
        username: user.username,
        role: user.role,
        full_name: user.full_name,
        employee_code: user.employee_code,
        joining_date: user.joining_date,
        employment_title: user.employment_title,
        permissions: normalizePermissions(user.role, user.permissions),
        access_controls: normalizeAccessControls(user.role, user.access_controls),
        diagnostic_modalities: forTechnician(user.role, user.diagnostic_modalities),
        hasProfileImage: Boolean(user.profile_image),
        id_card_updated_at: user.id_card_updated_at,
        active: user.active,
        collector_username: user.collector_username || null,
        collector_online_status: user.collector_online_status || null,
        created_at: user.created_at,
        is_protected_system_admin: isProtectedDefaultAdmin(user),
      })),
    });
  } catch (error) {
    next(error);
  }
});

userRouter.get("/:id", async (req, res, next) => {
  try {
    const user = await get(
      `SELECT id, username, role, full_name, employee_code, joining_date, employment_title, permissions, access_controls, diagnostic_modalities, profile_image, id_card_updated_at, password_changed_at, active, created_at
       FROM users
       WHERE id = ?`,
      [req.params.id]
    );

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const collector = await get(`SELECT s.collector_username, COALESCE(r.status, 'pending') AS online_status, a.id AS associate_id, a.name AS associate_name
      FROM staff_collector_links s JOIN associates a ON a.id = s.associate_id LEFT JOIN collector_online_requests r ON r.staff_user_id=s.staff_user_id WHERE s.staff_user_id = ?`, [user.id]);
    res.json({
      user: {
        ...user,
        permissions: normalizePermissions(user.role, user.permissions),
        access_controls: normalizeAccessControls(user.role, user.access_controls),
        diagnostic_modalities: forTechnician(user.role, user.diagnostic_modalities),
        is_protected_system_admin: isProtectedDefaultAdmin(user),
        collector: collector || null,
      },
    });
  } catch (error) {
    next(error);
  }
});

userRouter.post("/", async (req, res, next) => {
  try {
    const { username, password, role, fullName, joiningDate, employmentTitle, permissions, accessControls, profileImage } = req.body;
    let collectorSetup = null;
    if (req.body.collectorSetup) {
      const setup=req.body.collectorSetup;
      if (!setup || typeof setup !== 'object' || Array.isArray(setup) || Object.keys(setup).some(key=>!['username','password'].includes(key))
        || typeof setup.password !== 'string' || setup.password.length < 4 || setup.password.length > 128)
        return res.status(400).json({message:'Enter a collector username and a password of 4 to 128 characters.'});
      collectorSetup={username:setup.username,passwordHash:await hashManagedPasswordAsync(setup.password)};
    }
    const diagnosticModalities = validateDiagnosticModalities(role, req.body.diagnosticModalities);
    let { employeeCode } = req.body;
    
    if (!employeeCode) {
      const latest = await get(`SELECT id FROM users ORDER BY id DESC LIMIT 1`);
      const nextId = (latest?.id || 0) + 1;
      employeeCode = `EMP-${String(nextId).padStart(4, "0")}`;
    }

    const normalizedPermissions = normalizePermissions(role, permissions);
    const normalizedAccessControls = normalizeAccessControls(role, accessControls);
    assertDelegatedUserAccess(req.user, role, normalizedPermissions, normalizedAccessControls, diagnosticModalities);
    const managed = staffSyncService()?.managedStaffPasswords === true;
    if (typeof password !== 'string' || password.length < 4 || password.length > 128) return res.status(400).json({message:'The password must be 4 to 128 characters.'});
    const passwordHash = managed ? await hashManagedPasswordAsync(password) : hashPassword(password);
    const create = async () => {
    const created = await run(
      `INSERT INTO users (username, password, role, full_name, employee_code, joining_date, employment_title, permissions, access_controls, diagnostic_modalities, profile_image, id_card_updated_at, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)`,
      [
        username,
        passwordHash,
        role,
        fullName || username,
        employeeCode || null,
        joiningDate || null,
        employmentTitle || null,
        JSON.stringify(normalizedPermissions),
        JSON.stringify(normalizedAccessControls),
        diagnosticModalities,
        profileImage || null,
        profileImage ? new Date().toISOString() : null,
      ]
    );
    const user = await get(
      `SELECT id, username, role, full_name, employee_code, joining_date, employment_title, permissions, access_controls, diagnostic_modalities, profile_image, id_card_updated_at, active, created_at
       FROM users
       WHERE id = ?`,
      [created.id]
    );
    if (role !== ROLES.SUPERADMIN && !isProtectedDefaultAdmin(user)) await passwordVault.save(run,created.id,passwordHash,password);

    const collector = collectorSetup ? await linkStaffCollector({run,get,userId:created.id,setup:collectorSetup,actor:req.user}) : null;
    if (collector && role !== ROLES.SUPERADMIN && !isProtectedDefaultAdmin(user)) await passwordVault.saveCollector(run,created.id,collectorSetup.passwordHash,req.body.collectorSetup.password);
    await logAction({
      userId: req.user.id,
      action: "user_created",
      entityType: "user",
      entityId: created.id,
      meta: { username, role, fullName },
    });

    return {
        ...user,
        permissions: normalizePermissions(user.role, user.permissions),
        access_controls: normalizeAccessControls(user.role, user.access_controls),
        diagnostic_modalities: forTechnician(user.role, user.diagnostic_modalities),
        collector,
    };
    };
    const user = await transaction(create);
    notifyStaffSync();
    if (collectorSetup) notifyCollectorProvision();
    res.status(201).json({ user });
  } catch (error) {
    if (error.message.includes("UNIQUE")) {
      res.status(400).json({ message: "Username already exists" });
      return;
    }
    next(error);
  }
});

userRouter.patch("/:id", async (req, res, next) => {
  try {
    const current = await get("SELECT * FROM users WHERE id = ?", [req.params.id]);
    if (!current) {
      return res.status(404).json({ message: "User not found" });
    }

    if (isProtectedDefaultAdmin(current)) {
      return res.status(400).json({ message: `Protected superadmin account "${DEFAULT_SUPERADMIN_USERNAME}" cannot be edited` });
    }

    const role = req.body.role || current.role;
    const diagnosticModalities = validateDiagnosticModalities(role, req.body.diagnosticModalities, current);
    const convertingLegacyTechnician = role === ROLES.DIAGNOSTIC_TECHNICIAN && current.role !== role
      && forTechnician(current.role).length > 0;
    const permissions = normalizePermissions(role,
      req.body.permissions ?? (convertingLegacyTechnician ? normalizePermissions(current.role, current.permissions) : current.permissions));
    const accessControls = normalizeAccessControls(role,
      req.body.accessControls ?? (convertingLegacyTechnician ? normalizeAccessControls(current.role, current.access_controls) : current.access_controls));
    assertDelegatedUserAccess(req.user, role, permissions, accessControls, diagnosticModalities, current);
    const profileImage = Object.prototype.hasOwnProperty.call(req.body, "profileImage")
      ? req.body.profileImage
      : current.profile_image;
    const nextUsername = Object.prototype.hasOwnProperty.call(req.body, "username") && canRecoverUserCredentials(req.user)
      ? req.body.username
      : current.username;
    const changingPassword = req.body.password && canRecoverUserCredentials(req.user);
    const managed = staffSyncService()?.managedStaffPasswords === true;
    if (changingPassword && (typeof req.body.password !== 'string' || req.body.password.length < 4 || req.body.password.length > 128)) return res.status(400).json({message:'The password must be 4 to 128 characters.'});
    const nextPassword = changingPassword ? (managed ? await hashManagedPasswordAsync(req.body.password) : hashPassword(req.body.password)) : current.password;

    await run(
      `UPDATE users
       SET username = ?,
           password = ?,
           password_changed_at = CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE password_changed_at END,
           full_name = COALESCE(?, full_name),
           employee_code = COALESCE(?, employee_code),
           joining_date = COALESCE(?, joining_date),
           employment_title = COALESCE(?, employment_title),
           role = COALESCE(?, role),
           permissions = ?,
           access_controls = ?,
           diagnostic_modalities = ?,
           profile_image = ?,
           id_card_updated_at = ?,
           active = COALESCE(?, active)
       WHERE id = ?`,
      [
        nextUsername,
        nextPassword,
        req.body.password && canRecoverUserCredentials(req.user) ? 1 : 0,
        req.body.fullName || null,
        req.body.employeeCode || null,
        req.body.joiningDate || null,
        req.body.employmentTitle || null,
        role,
        JSON.stringify(permissions),
        JSON.stringify(accessControls),
        diagnosticModalities,
        profileImage || null,
        Object.prototype.hasOwnProperty.call(req.body, "profileImage") ? new Date().toISOString() : current.id_card_updated_at,
        req.body.active,
        req.params.id,
      ]
    );
    if (changingPassword && current.role !== ROLES.SUPERADMIN && !isProtectedDefaultAdmin(current)) await passwordVault.save(run,current.id,nextPassword,req.body.password);

    await logAction({
      userId: req.user.id,
      action: "user_updated",
      entityType: "user",
      entityId: req.params.id,
      meta: { ...req.body, password: req.body.password ? "[REDACTED]" : undefined },
    });

    const updatedActive=await get('SELECT active FROM users WHERE id=?',[req.params.id]);
    if (Number(updatedActive?.active)!==1) await invalidateUserSessions(req.params.id);
    else await refreshUserSessions(req.params.id);
    notifyStaffSync();

    res.json({ ok: true });
  } catch (error) {
    if (error.message.includes("UNIQUE")) {
      return res.status(400).json({ message: "Username already exists" });
    }
    next(error);
  }
});

userRouter.post('/:id/collector', async (req,res,next) => {
  try {
    const userId=Number(req.params.id), setup=req.body;
    if (!Number.isSafeInteger(userId) || userId<1 || !setup || typeof setup !== 'object' || Array.isArray(setup)
      || Object.keys(setup).some(key=>!['username','password'].includes(key)) || typeof setup.password !== 'string'
      || setup.password.length < 4 || setup.password.length > 128) return res.status(400).json({message:'Enter a collector username and a password of 4 to 128 characters.'});
    const passwordHash=await hashManagedPasswordAsync(setup.password);
    const collector=await transaction(async()=>{
      const current=await get('SELECT * FROM users WHERE id=?',[userId]);
      if (!current) {const error=new Error('Employee not found');error.statusCode=404;throw error;}
      assertDelegatedUserAccess(req.user,current.role,normalizePermissions(current.role,current.permissions),normalizeAccessControls(current.role,current.access_controls),current.diagnostic_modalities,current);
      const result=await linkStaffCollector({run,get,userId,setup:{username:setup.username,passwordHash},actor:req.user});
      if (current.role !== ROLES.SUPERADMIN && !isProtectedDefaultAdmin(current)) await passwordVault.saveCollector(run,userId,passwordHash,setup.password);
      await logAction({userId:req.user.id,action:'staff_collector_requested',entityType:'user',entityId:userId,meta:{collectorUsername:result.username,onlineStatus:'pending'}});
      return result;
    });
    notifyCollectorProvision();
    res.status(201).json({collector});
  } catch(error) {if (/UNIQUE/i.test(error.message)) return res.status(409).json({message:'Collector username is already in use'});next(error);}
});

// Only an unprovisioned request can be changed locally. Once provisioning is
// enabled, or an attempt has conflicted, a cloud-side credential update is
// needed to avoid silently diverging from an existing online account.
userRouter.patch('/:id/collector', async (req,res,next) => {
  try {
    const userId=Number(req.params.id), input=req.body;
    if (!Number.isSafeInteger(userId) || userId<1 || !input || typeof input!=='object' || Array.isArray(input)
      || Object.keys(input).some(key=>!['username','password'].includes(key))
      || typeof input.username!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(input.username.trim())
      || (input.password !== undefined && (typeof input.password!=='string' || (input.password.length>0 && (input.password.length<4 || input.password.length>128)))))
      return res.status(400).json({message:'Enter a valid collector username and, if changing it, a password of 4 to 128 characters.'});
    if (staffSyncService()?.retryCollectorProvision) return res.status(409).json({message:'Online collector activation is enabled. Changing these credentials requires cloud account management.'});
    const username=input.username.trim();
    const hash=input.password ? await hashManagedPasswordAsync(input.password) : null;
    await transaction(async()=>{
      const current=await get('SELECT * FROM users WHERE id=?',[userId]);
      if (!current) {const error=new Error('Employee not found');error.statusCode=404;throw error;}
      assertDelegatedUserAccess(req.user,current.role,normalizePermissions(current.role,current.permissions),normalizeAccessControls(current.role,current.access_controls),current.diagnostic_modalities,current);
      const request=await get('SELECT status FROM collector_online_requests WHERE staff_user_id=?',[userId]);
      if (!request || request.status!=='pending') {const error=new Error('This collector account requires cloud account management before its credentials can be changed.');error.statusCode=409;throw error;}
      const duplicate=await onlineIdInUse(get,username,userId);
      if (duplicate) {const error=new Error('Collector username is already in use');error.statusCode=409;throw error;}
      await run('UPDATE staff_collector_links SET collector_username=? WHERE staff_user_id=?',[username,userId]);
      await run('UPDATE collector_online_requests SET collector_username=?, password_hash=COALESCE(?,password_hash) WHERE staff_user_id=? AND status=?',[username,hash,userId,'pending']);
      if (hash && current.role !== ROLES.SUPERADMIN && !isProtectedDefaultAdmin(current)) await passwordVault.saveCollector(run,userId,hash,input.password);
      await logAction({userId:req.user.id,action:'staff_collector_credentials_updated',entityType:'user',entityId:userId,meta:{collectorUsername:username,passwordReset:Boolean(hash)}});
    });
    res.json({ok:true,onlineStatus:'pending'});
  } catch(error) {if (/UNIQUE/i.test(error.message)) return res.status(409).json({message:'Collector username is already in use'});next(error);}
});

userRouter.get('/:id/collector/reveal-password', async (req,res,next) => {
  try {
    const id=Number(req.params.id);
    if (!Number.isSafeInteger(id) || id<1) return res.status(400).json({message:'Invalid user'});
    const user=await get('SELECT id,role,username FROM users WHERE id=?',[id]);
    if (!user) return res.status(404).json({message:'User not found'});
    if (user.role===ROLES.SUPERADMIN || isProtectedDefaultAdmin(user)) return res.status(403).json({message:'Superadmin passwords cannot be displayed.'});
    res.set('Cache-Control','no-store');
    if (staffSyncService()?.retryCollectorProvision) return res.json({available:false,message:'Online activation is enabled; check credentials through cloud account management.'});
    const stored=await get(`SELECT v.encrypted_password FROM collector_password_vault v JOIN collector_online_requests r
      ON r.staff_user_id=v.staff_user_id AND r.password_hash=v.password_hash WHERE v.staff_user_id=? AND r.status='pending'`,[id]);
    if (!stored) return res.json({available:false,message:'No viewable pending collector password is stored.'});
    let password; try { password=passwordVault.unsealCollector(id,stored.encrypted_password); }
    catch { return res.status(409).json({message:'Collector password is unavailable. Set a new password to enable viewing.'}); }
    await logAction({userId:req.user.id,action:'collector_password_viewed',entityType:'user',entityId:id});
    return res.json({available:true,password});
  } catch(error) { next(error); }
});

userRouter.post('/:id/cloud-preflight', async (req, res, next) => {
  try {
    const userId = Number(req.params.id);
    if (!Number.isSafeInteger(userId) || userId < 1) return res.status(400).json({ message: 'Invalid employee' });
    const current = await get('SELECT * FROM users WHERE id = ?', [userId]);
    if (!current) return res.status(404).json({ message: 'Employee not found' });
    assertDelegatedUserAccess(req.user, current.role, normalizePermissions(current.role, current.permissions),
      normalizeAccessControls(current.role, current.access_controls), current.diagnostic_modalities, current);
    const service = require('../services/cloudSyncRuntime').getCloudSyncService();
    if (!service?.checkStaffIdentity) return res.status(503).json({ message: 'Cloud staff account setup is not enabled' });
    res.json(await service.checkStaffIdentity(userId));
  } catch (error) { next(error); }
});

userRouter.post('/:id/cloud-collector-link', (_req, res) => res.status(410).json({ message: 'Collector accounts are managed separately from staff users.' }));

userRouter.delete("/:id", async (req, res, next) => {
  try {
    const userId = parseInt(req.params.id);
    const userToDelete = await get("SELECT * FROM users WHERE id = ?", [userId]);
    if (!userToDelete) {
      return res.status(404).json({ message: "Employee not found" });
    }

    if (isProtectedDefaultAdmin(userToDelete)) {
      return res.status(400).json({ message: `Protected superadmin account "${DEFAULT_SUPERADMIN_USERNAME}" cannot be deleted` });
    }

    if (userToDelete.id === req.user.id) {
      return res.status(400).json({ message: "Cannot delete your own account" });
    }
    assertDelegatedUserAccess(req.user, userToDelete.role,
      normalizePermissions(userToDelete.role, userToDelete.permissions),
      normalizeAccessControls(userToDelete.role, userToDelete.access_controls), userToDelete.diagnostic_modalities, userToDelete);

    // Perform permanent deletion. 
    // We disable foreign keys temporarily so that we can delete users who have created records (bills, logs, etc.).
    // The system uses LEFT JOINs for user lookups, so historical records will simply show 'N/A' or 'Deleted User' instead of crashing.
    await run("PRAGMA foreign_keys = OFF");
    try {
      await transaction(async () => {
        await run("DELETE FROM collector_online_requests WHERE staff_user_id = ? AND status = 'pending'", [userId]);
        await run("DELETE FROM staff_collector_links WHERE staff_user_id = ? AND online_status = 'pending'", [userId]);
        await run("DELETE FROM users WHERE id = ?", [userId]);
      });
    } finally {
      await run("PRAGMA foreign_keys = ON");
    }
    await invalidateUserSessions(userId);

    await logAction({
      userId: req.user.id,
      action: "user_deleted",
      entityType: "user",
      entityId: userId,
      meta: { username: userToDelete.username },
    });
    notifyStaffSync();

    res.json({ ok: true, message: "Employee deleted permanently" });
  } catch (error) {
    next(error);
  }
});

module.exports = { userRouter };
