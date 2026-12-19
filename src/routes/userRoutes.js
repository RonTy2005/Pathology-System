const express = require("express");
const { all, get, run, transaction } = require("../db/helpers");
const { allowPermissions } = require("../middleware/auth");
const { hashPassword, refreshUserSessions, normalizeAccessControls, normalizePermissions } = require("../services/authService");
const { logAction } = require("../services/logService");
const { DEFAULT_SUPERADMIN_USERNAME, PERMISSIONS, ROLES, isAdministrativeRole } = require("../config/constants");
const { forTechnician } = require("../../frontend/scripts/diagnostic-modalities");
const { linkStaffCollector } = require("../services/staffCollectorLink");

const userRouter = express.Router();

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

userRouter.get("/", async (_req, res, next) => {
  try {
    const users = await all(
`SELECT id, username, role, full_name, employee_code, joining_date, employment_title, permissions, access_controls, diagnostic_modalities, profile_image, id_card_updated_at, active, created_at
       FROM users
       ORDER BY created_at DESC`
    );
    res.json({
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

    const collector = await get(`SELECT s.collector_username, s.online_status, a.id AS associate_id, a.name AS associate_name
      FROM staff_collector_links s JOIN associates a ON a.id = s.associate_id WHERE s.staff_user_id = ?`, [user.id]);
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
    const create = async () => {
    if (await get('SELECT staff_user_id FROM staff_collector_links WHERE collector_username = ? COLLATE NOCASE', [username])) {
      const error = new Error('Username is already reserved for a collector'); error.statusCode = 400; throw error;
    }
    const created = await run(
      `INSERT INTO users (username, password, role, full_name, employee_code, joining_date, employment_title, permissions, access_controls, diagnostic_modalities, profile_image, id_card_updated_at, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)`,
      [
        username,
        hashPassword(password),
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

    let collector = null;
    if (req.body.collectorSetup) {
      collector = await linkStaffCollector({ run, get, userId: created.id, setup: req.body.collectorSetup, actor: req.user });
      await logAction({ userId: req.user.id, action: 'staff_collector_linked', entityType: 'user', entityId: created.id,
        meta: { associateId: collector.associateId, collectorUsername: collector.username, onlineStatus: 'pending' } });
    }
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
    const user = req.body.collectorSetup ? await transaction(create) : await create();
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
    if (nextUsername !== current.username && await get('SELECT staff_user_id FROM staff_collector_links WHERE collector_username = ? COLLATE NOCASE', [nextUsername])) {
      return res.status(400).json({ message: 'Username is already reserved for a collector' });
    }
    const nextPassword = req.body.password && canRecoverUserCredentials(req.user)
      ? hashPassword(req.body.password)
      : current.password;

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

    await logAction({
      userId: req.user.id,
      action: "user_updated",
      entityType: "user",
      entityId: req.params.id,
      meta: { ...req.body, password: req.body.password ? "[REDACTED]" : undefined },
    });

    await refreshUserSessions(req.params.id);

    res.json({ ok: true });
  } catch (error) {
    if (error.message.includes("UNIQUE")) {
      return res.status(400).json({ message: "Username already exists" });
    }
    next(error);
  }
});

userRouter.post('/:id/collector', async (req, res, next) => {
  try {
    const userId = Number(req.params.id);
    const collector = await transaction(async () => {
      const current = await get('SELECT * FROM users WHERE id = ?', [userId]);
      if (!current) { const error = new Error('Employee not found'); error.statusCode = 404; throw error; }
      assertDelegatedUserAccess(req.user, current.role, normalizePermissions(current.role, current.permissions),
        normalizeAccessControls(current.role, current.access_controls), current.diagnostic_modalities, current);
      const linked = await linkStaffCollector({ run, get, userId, setup: req.body, actor: req.user });
      await logAction({ userId: req.user.id, action: 'staff_collector_linked', entityType: 'user', entityId: userId,
        meta: { associateId: linked.associateId, collectorUsername: linked.username, onlineStatus: 'pending' } });
      return linked;
    });
    res.status(201).json({ collector });
  } catch (error) {
    if (error.message.includes('UNIQUE')) return res.status(400).json({ message: 'The collector username or associate is already linked' });
    next(error);
  }
});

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
        await run("DELETE FROM staff_collector_links WHERE staff_user_id = ? AND online_status = 'pending'", [userId]);
        await run("DELETE FROM users WHERE id = ?", [userId]);
      });
    } finally {
      await run("PRAGMA foreign_keys = ON");
    }

    await logAction({
      userId: req.user.id,
      action: "user_deleted",
      entityType: "user",
      entityId: userId,
      meta: { username: userToDelete.username },
    });

    res.json({ ok: true, message: "Employee deleted permanently" });
  } catch (error) {
    next(error);
  }
});

module.exports = { userRouter };
