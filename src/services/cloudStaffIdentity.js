const crypto = require('node:crypto');
const { normalizePermissions, normalizeAccessControls } = require('./authService');
const { forTechnician } = require('../../frontend/scripts/diagnostic-modalities');
const { DEFAULT_SUPERADMIN_USERNAME } = require('../config/constants');

// Account identity is separate from the username so a username collision or
// rename can never merge two employees. This module does not send data or
// alter credentials; sync and collision resolution are implemented separately.
function createCloudStaffIdentity({ run, get }) {
  async function initialize() {
    // Do not cascade deleted users: a future sync needs the key to revoke the
    // corresponding cloud account even after the local user was removed.
    await run(`CREATE TABLE IF NOT EXISTS cloud_staff_identity (
      user_id INTEGER PRIMARY KEY, source_user_key TEXT NOT NULL UNIQUE
    )`);
  }

  async function describe(userId) {
    if (!Number.isSafeInteger(userId) || userId < 1) throw new Error('Invalid user');
    const user = await get(`SELECT id, username, role, full_name, permissions, access_controls, diagnostic_modalities, active
      FROM users WHERE id = ?`, [userId]);
    if (!user) return null;
    // The installation's built-in account is shared across installations;
    // it requires an explicit secure setup instead of automatic migration.
    if (String(user.username).toLowerCase() === DEFAULT_SUPERADMIN_USERNAME.toLowerCase()) {
      return { status: 'manual_setup_required' };
    }
    await run('INSERT OR IGNORE INTO cloud_staff_identity(user_id, source_user_key) VALUES (?, ?)', [userId, crypto.randomUUID()]);
    const identity = await get('SELECT source_user_key FROM cloud_staff_identity WHERE user_id = ?', [userId]);
    if (!identity) throw new Error('Could not create user identity');
    return { status: 'ready', sourceUserKey: identity.source_user_key, username: user.username,
      role: user.role, fullName: user.full_name || user.username, active: Number(user.active) === 1,
      permissions: normalizePermissions(user.role, user.permissions),
      accessControls: normalizeAccessControls(user.role, user.access_controls),
      modalities: forTechnician(user.role, user.diagnostic_modalities) };
  }
  return { initialize, describe };
}

module.exports = { createCloudStaffIdentity };
