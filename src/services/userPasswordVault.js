const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {dataDirectory} = require('../config/paths');
const keyPath = path.join(dataDirectory, 'labshield-password-vault.key');

function key() {
  try { return read(); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    fs.mkdirSync(dataDirectory, {recursive:true});
    try { fs.writeFileSync(keyPath, crypto.randomBytes(32), {flag:'wx',mode:0o600}); }
    catch (createError) { if (createError.code !== 'EEXIST') throw createError; }
    return read();
  }
}
function read() {
  const value=fs.readFileSync(keyPath);
  if (value.length!==32) throw new Error('Password vault key is invalid');
  return value;
}
function seal(userId, password) {
  const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv('aes-256-gcm',key(),iv);
  cipher.setAAD(Buffer.from(String(userId)));
  const body=Buffer.concat([cipher.update(password,'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64');
}
function unseal(userId, encrypted) {
  const bytes=Buffer.from(encrypted,'base64');
  if (bytes.length<28) throw new Error('Password vault entry is invalid');
  const decipher=crypto.createDecipheriv('aes-256-gcm',read(),bytes.subarray(0,12));
  decipher.setAAD(Buffer.from(String(userId))); decipher.setAuthTag(bytes.subarray(12,28));
  return Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8');
}
async function save(run,userId,hash,password) {
  await run('INSERT INTO user_password_vault(user_id,password_hash,encrypted_password) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET password_hash=excluded.password_hash,encrypted_password=excluded.encrypted_password',[userId,hash,seal(userId,password)]);
}
async function saveCollector(run,userId,hash,password) {
  await run('INSERT INTO collector_password_vault(staff_user_id,password_hash,encrypted_password) VALUES (?,?,?) ON CONFLICT(staff_user_id) DO UPDATE SET password_hash=excluded.password_hash,encrypted_password=excluded.encrypted_password',[userId,hash,seal(`collector:${userId}`,password)]);
}
function unsealCollector(userId,encrypted) { return unseal(`collector:${userId}`,encrypted); }
module.exports={save,unseal,saveCollector,unsealCollector};
