const { randomBytes, scrypt, scryptSync, timingSafeEqual } = require('node:crypto');

// Matches the versioned cloud account format. Existing local password hashes
// remain valid and are not automatically rewritten.
const OPTIONS = { N:16384, r:8, p:5, maxmem:64*1024*1024 };
function hashManagedPassword(password) {
  if (typeof password !== 'string' || password.length < 4 || password.length > 128) throw new Error('Password must be 4 to 128 characters');
  const salt=randomBytes(16);
  return `scrypt-v1:${salt.toString('hex')}:${scryptSync(password,salt,32,OPTIONS).toString('hex')}`;
}
function hashManagedPasswordAsync(password) {
  if (typeof password !== 'string' || password.length < 4 || password.length > 128) return Promise.reject(new Error('Password must be 4 to 128 characters'));
  const salt=randomBytes(16);
  return new Promise((resolve,reject)=>scrypt(password,salt,32,OPTIONS,(error,value)=>error?reject(error):resolve(`scrypt-v1:${salt.toString('hex')}:${value.toString('hex')}`)));
}
function verifyManagedPassword(password, stored) {
  if (typeof password !== 'string' || password.length > 128 || typeof stored !== 'string') return false;
  const match=/^scrypt-v1:([0-9a-f]{32}):([0-9a-f]{64})$/.exec(stored);
  if (!match) return false;
  const expected=Buffer.from(match[2],'hex');
  const actual=scryptSync(password,Buffer.from(match[1],'hex'),32,OPTIONS);
  return timingSafeEqual(actual,expected);
}
module.exports = { hashManagedPassword, hashManagedPasswordAsync, verifyManagedPassword };
