const express = require("express");
const { authenticate, createSession, destroySession, getSession, hashPassword, verifyPassword, invalidateOtherUserSessions } = require("../services/authService");
const { get, run, transaction } = require("../db/helpers");
const { authRequired } = require("../middleware/auth");
const { logAction } = require("../services/logService");
const { isBusinessSetupComplete, getBusinessSettings } = require("../services/businessSettingsService");
const { getSubscriptionStatus } = require("../services/subscriptionService");
const { ROLES } = require("../config/constants");

const authRouter = express.Router();

authRouter.post("/login", async (req, res, next) => {
  try {
    const { username, password } = req.body;
    const user = await authenticate(username, password);

    if (!user) {
      return res.status(401).json({ message: "Invalid username or password" });
    }

    const subscription = await getSubscriptionStatus();
    if (!subscription.active && user.role !== ROLES.SUPERADMIN) {
      return res.status(423).json({
        message: "This application subscription has expired. Please contact the Super Admin to renew it.",
        code: "SUBSCRIPTION_EXPIRED",
      });
    }

    const token = await createSession(user);
    await logAction({
      userId: user.id,
      action: "login",
      entityType: "session",
      entityId: token.slice(0, 12),
      meta: { username: user.username },
    });

    const session = await getSession(token);
    const setupRequired = user.role === ROLES.SUPERADMIN && !(await isBusinessSetupComplete());

    res.json({
      token,
      user: session.user,
      setupRequired,
      subscription,
      subscriptionExpired: !subscription.active,
    });
  } catch (error) {
    next(error);
  }
});

authRouter.get("/me", authRequired, async (req, res) => {
  res.json({ user: req.user });
});

authRouter.get("/profile", authRequired, async (req, res, next) => {
  try {
    const user = await get(`SELECT id, username, role, full_name, employee_code, joining_date, employment_title,
      permissions, access_controls, diagnostic_modalities, profile_image, id_card_updated_at, password_changed_at, active, created_at
      FROM users WHERE id = ? AND active = 1`, [req.user.id]);
    if (!user) return res.status(404).json({ message: "Profile not found" });
    const settings = await getBusinessSettings();
    res.set("Cache-Control", "no-store");
    return res.json({ user, facility: { businessName: settings.businessName, address: settings.address, phone: settings.phone } });
  } catch (error) { next(error); }
});

authRouter.patch("/profile/image", authRequired, async (req, res, next) => {
  try {
    const value = req.body?.profileImage;
    let image = null;
    if (value !== null) {
      if (typeof value !== "string" || value.length > 2_800_050) return res.status(400).json({ message: "Choose a PNG, JPEG or WebP image under 2 MB." });
      const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value);
      if (!match) return res.status(400).json({ message: "Choose a PNG, JPEG or WebP image under 2 MB." });
      const bytes = Buffer.from(match[2], "base64");
      const type = match[1].toLowerCase();
      const valid = type === 'png' ? bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
        : type === 'jpeg' ? bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
          : bytes.length >= 12 && bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP';
      if (!valid || bytes.length > 2 * 1024 * 1024) return res.status(400).json({ message: "Choose a PNG, JPEG or WebP image under 2 MB." });
      image = value;
    }
    await transaction(async () => {
      await run("UPDATE users SET profile_image = ?, id_card_updated_at = CURRENT_TIMESTAMP WHERE id = ?", [image, req.user.id]);
      await logAction({ userId: req.user.id, action: "profile_image_updated", entityType: "user", entityId: req.user.id });
    });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

authRouter.post("/profile/password", authRequired, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== "string" || typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 128) {
      return res.status(400).json({ message: "Enter your current password and a new password of 8 to 128 characters." });
    }
    if (currentPassword === newPassword) return res.status(400).json({ message: "Choose a different new password." });
    const user = await get("SELECT password FROM users WHERE id = ? AND active = 1", [req.user.id]);
    if (!user || !verifyPassword(currentPassword, user.password)) return res.status(403).json({ message: "Current password is incorrect." });
    const hashed = hashPassword(newPassword);
    await transaction(async () => {
      const updated = await run("UPDATE users SET password = ?, password_changed_at = CURRENT_TIMESTAMP WHERE id = ? AND password = ? AND active = 1", [hashed, req.user.id, user.password]);
      if (!updated.changes) { const error = new Error("Password changed elsewhere. Please sign in again."); error.statusCode = 409; throw error; }
      await invalidateOtherUserSessions(req.user.id, req.token);
      await logAction({ userId: req.user.id, action: "profile_password_changed", entityType: "user", entityId: req.user.id });
    });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

authRouter.post("/logout", authRequired, async (req, res, next) => {
  try {
    await logAction({
      userId: req.user.id,
      action: "logout",
      entityType: "session",
      entityId: req.token.slice(0, 12),
    });
    await destroySession(req.token);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

module.exports = { authRouter };
