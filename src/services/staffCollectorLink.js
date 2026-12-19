const { ACCESS_CONTROLS, PERMISSIONS } = require('../config/constants');

function error(message, statusCode = 400) { const e = new Error(message); e.statusCode = statusCode; return e; }

// Called inside the same transaction as user creation or account linking.
// It reserves a local username only: it does not create a cloud login.
async function linkStaffCollector({ run, get, userId, setup, actor }) {
  if (!Array.isArray(actor?.permissions) || !actor.permissions.includes(PERMISSIONS.MANAGE_USERS)
    || !actor.permissions.includes(PERMISSIONS.MANAGE_ASSOCIATES)) throw error('User management and associate permissions are required', 403);
  if (!Number.isSafeInteger(userId) || userId < 1 || !setup || typeof setup !== 'object') throw error('Invalid collector setup');
  const username = typeof setup.username === 'string' ? setup.username.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(username)) throw error('Enter a collector username using 3 to 64 letters, numbers, dots, underscores or hyphens');
  const user = await get('SELECT id, username, full_name FROM users WHERE id = ?', [userId]);
  if (!user) throw error('Employee not found', 404);
  if (await get('SELECT staff_user_id FROM staff_collector_links WHERE staff_user_id = ?', [userId])) throw error('This employee already has a linked collector');
  if (await get('SELECT id FROM users WHERE username = ? COLLATE NOCASE', [username])) throw error('Collector username is already in use');
  if (await get('SELECT staff_user_id FROM staff_collector_links WHERE collector_username = ? COLLATE NOCASE', [username])) throw error('Collector username is already in use');
  let associate;
  if (setup.mode === 'existing') {
    if (!Number.isSafeInteger(setup.associateId) || setup.associateId < 1) throw error('Select an associate');
    associate = await get('SELECT id, name, active, associate_type, commission_percent FROM associates WHERE id = ?', [setup.associateId]);
    if (!associate || !associate.active || associate.associate_type !== 'collector') throw error('Select an active collector record');
    if (Number(associate.commission_percent || 0) !== 0) throw error('This collector has a commission configured. Review its existing commission before linking it.');
  } else if (setup.mode === 'new') {
    if (!actor.accessControls?.[ACCESS_CONTROLS.ADD_ASSOCIATE]) throw error('Associate entry is disabled for this user', 403);
    const name = typeof setup.name === 'string' ? setup.name.trim() : '';
    const phone = typeof setup.phone === 'string' ? setup.phone.trim() : '';
    if (!name || name.length > 150 || phone.length > 40) throw error('Enter a valid collector name and phone');
    const max = await get("SELECT COALESCE(MAX(CAST(SUBSTR(associate_code, 5) AS INTEGER)), 0) AS value FROM associates WHERE associate_code GLOB 'ASC-[0-9]*'");
    const code = `ASC-${String(Number(max.value) + 1).padStart(4, '0')}`;
    const created = await run("INSERT INTO associates (associate_code,name,associate_type,phone,commission_percent,active,created_at) VALUES (?,?,'collector',?,0,1,CURRENT_TIMESTAMP)", [code, name, phone || null]);
    associate = { id: created.id, name, active: 1 };
  } else throw error('Choose an existing associate or create one');
  if (await get('SELECT staff_user_id FROM staff_collector_links WHERE associate_id = ?', [associate.id])) throw error('This associate is already linked to an employee');
  await run('INSERT INTO staff_collector_links(staff_user_id,associate_id,collector_username) VALUES (?,?,?)', [userId, associate.id, username]);
  return { associateId: associate.id, associateName: associate.name, username, onlineStatus: 'pending' };
}

module.exports = { linkStaffCollector };
