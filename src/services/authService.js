const crypto = require("crypto");
const { get, run } = require("../db/helpers");
const { PERMISSIONS, ROLE_ACCESS_CONTROL_DEFAULTS, ROLE_PERMISSION_DEFAULTS } = require("../config/constants");
const { forTechnician } = require("../../frontend/scripts/diagnostic-modalities");

const sessions = new Map();
const KNOWN_PERMISSIONS = new Set(Object.values(PERMISSIONS));

function normalizePermissions(role, rawPermissions) {
  const defaultPermissions = ROLE_PERMISSION_DEFAULTS[role] || [];
  if (rawPermissions === undefined || rawPermissions === null || rawPermissions === "") {
    return defaultPermissions;
  }

  try {
    const parsed = Array.isArray(rawPermissions) ? rawPermissions : JSON.parse(rawPermissions);
    if (!Array.isArray(parsed)) {
      return defaultPermissions;
    }

    const permissions = new Set(parsed.filter((permission) => KNOWN_PERMISSIONS.has(permission)));
    if (role === 'superadmin') {
      permissions.add(PERMISSIONS.ASSIGN_COLLECTION_CASES);
      permissions.add(PERMISSIONS.BACKDATE_REGISTRATION);
    }
    if (permissions.has(PERMISSIONS.DOWNLOAD_REPORTS) || permissions.has(PERMISSIONS.SHARE_WHATSAPP_PDF)) {
      permissions.add(PERMISSIONS.VIEW_REPORTS);
    }
    return Array.from(permissions);
  } catch (_error) {
    return defaultPermissions;
  }
}

function normalizeAccessControls(role, rawAccessControls) {
  const defaults = ROLE_ACCESS_CONTROL_DEFAULTS[role] || {};

  if (!rawAccessControls) {
    return defaults;
  }

  try {
    const parsed = typeof rawAccessControls === "string" ? JSON.parse(rawAccessControls) : rawAccessControls;
    return { ...defaults, ...parsed };
  } catch (_error) {
    return defaults;
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, "sha512").toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (typeof storedHash === 'string' && storedHash.startsWith('scrypt-v1:')) {
    return require('./managedPassword').verifyManagedPassword(password, storedHash);
  }
  if (!storedHash || !storedHash.includes(":")) {
    return password === storedHash;
  }

  const [salt, originalHash] = storedHash.split(":");
  const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, "sha512").toString("hex");
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(originalHash));
}

function buildSession(token, user, createdAt = Date.now()) {
  const permissions = normalizePermissions(user.role, user.permissions);
  const accessControls = normalizeAccessControls(user.role, user.access_controls);
  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      fullName: user.full_name,
      permissions,
      accessControls,
      diagnosticModalities: forTechnician(user.role, user.diagnostic_modalities),
    },
    createdAt,
  };
}

async function createSession(user) {
  const token = crypto.randomBytes(32).toString("hex");
  const session = buildSession(token, user);
  await run(
    "INSERT INTO user_sessions (token, user_id) VALUES (?, ?)",
    [token, user.id]
  );
  sessions.set(token, session);
  return token;
}

async function getSession(token) {
  const cached = sessions.get(token);
  if (cached) return cached;

  const stored = await get(
    `SELECT s.token, s.created_at, u.id, u.username, u.role, u.full_name, u.permissions, u.access_controls, u.diagnostic_modalities
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND u.active = 1`,
    [token]
  );
  if (!stored) return null;

  const createdAt = Date.parse(stored.created_at || "") || Date.now();
  const session = buildSession(token, stored, createdAt);
  sessions.set(token, session);
  return session;
}

async function destroySession(token) {
  sessions.delete(token);
  await run("DELETE FROM user_sessions WHERE token = ?", [token]);
}

async function invalidateUserSessions(userId) {
  for (const [token, session] of sessions.entries()) {
    if (Number(session.user?.id) === Number(userId)) {
      sessions.delete(token);
    }
  }
  await run("DELETE FROM user_sessions WHERE user_id = ?", [userId]);
}

async function invalidateOtherUserSessions(userId, currentToken) {
  await run("DELETE FROM user_sessions WHERE user_id = ? AND token <> ?", [userId, currentToken]);
  for (const [token, session] of sessions.entries()) {
    if (Number(session.user?.id) === Number(userId) && token !== currentToken) sessions.delete(token);
  }
}

// Permission changes should take effect without leaving an already signed-in
// colleague stranded on an empty workspace. Keep their token, but replace the
// cached user snapshot with the newly saved permissions. A restarted server
// already reads this same user record from the database on the next request.
async function refreshUserSessions(userId) {
  const user = await get(
    `SELECT id, username, role, full_name, permissions, access_controls, diagnostic_modalities
     FROM users
     WHERE id = ? AND active = 1`,
    [userId]
  );
  if (!user) return 0;

  let refreshed = 0;
  for (const [token, session] of sessions.entries()) {
    if (Number(session.user?.id) !== Number(userId)) continue;
    sessions.set(token, buildSession(token, user, session.createdAt));
    refreshed += 1;
  }
  return refreshed;
}

async function authenticate(username, password) {
  const user = await get(
    `SELECT id, username, password, role, full_name, permissions, access_controls, diagnostic_modalities, active
     FROM users
     WHERE username = ?`,
    [username]
  );

  if (!user || !user.active) {
    return null;
  }

  if (!verifyPassword(password, user.password)) {
    return null;
  }

  return user;
}

module.exports = {
  authenticate,
  createSession,
  destroySession,
  invalidateUserSessions,
  invalidateOtherUserSessions,
  refreshUserSessions,
  getSession,
  hashPassword,
  verifyPassword,
  normalizePermissions,
  normalizeAccessControls,
};
