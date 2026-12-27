// Creates credentials only for an isolated fictional-data portal. The output
// contains password hashes and application assets, never the passwords.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { hashManagedPassword } = require('../src/services/managedPassword');

const root = path.resolve(__dirname, '..');
const website = path.resolve(root, '../Nexora Web Studio/labsheild-vercel/dist');
const workspace = path.resolve(root, '../LAB LMS page/workspace');
const privateDir = path.join(process.env.LOCALAPPDATA || os.homedir(), 'LabShieldPortalTest');
const credentialsPath = path.join(privateDir, 'credentials.txt');
const assetsOnly = process.argv.includes('--assets-only');
const accounts = assetsOnly ? [] : [
  { username:'test-owner', role:'owner', labId:null, fullName:'Test owner', permissions:[] },
  { username:'test-admin', role:'lab_admin', labId:'lab_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', fullName:'Test administrator', permissions:['manage_patients','view_reports','manage_users','manage_associates'] },
  { username:'test-collector', role:'agent', labId:'lab_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', fullName:'Test collector', permissions:['manage_patients','manage_billing','view_reports'] },
  { username:'test-associate', role:'associate', labId:'lab_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', fullName:'Test associate', permissions:['view_reports'] },
];
if (!assetsOnly) {
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  if (fs.existsSync(credentialsPath)) throw new Error('Test portal credentials already exist; preserve them and review the existing deployment.');
  const credentials = [];
  for (const account of accounts) {
    const password = crypto.randomBytes(24).toString('base64url');
    credentials.push(`${account.username}: ${password}`);
    account.passwordHash = hashManagedPassword(password);
  }
  fs.writeFileSync(credentialsPath, `LabShield isolated test portal. These accounts do not access installed lab data.\r\n\r\n${credentials.join('\r\n')}\r\n`, { flag:'wx', mode:0o600 });
}

const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const banner = '<div role="status" style="padding:12px 20px;background:#fff2cc;color:#513d00;font:600 14px Arial,sans-serif;text-align:center">TEST PORTAL — fictional data only. Not connected to installed labs; bookings do not reach a lab.</div>';
const signin = read(website,'signin.html')
  .replace('<body>', `<body>${banner}`)
  .replace('Staff sign-in is being set up. Accounts will be available once the service is ready.', 'Use a test account to try the isolated portal.')
  .replace('STAFF ACCESS','TEST ACCESS');
const workspaceHtml = read(workspace,'index.html')
  .replace('<body>', `<body>${banner}`)
  .replace('Choose tests and record the amount collected. The booking is sent to your lab when its server connects.', 'Create a fictional test booking. It stays in this test portal and is not sent to a lab.');
const assets = {
  '/signin.html':{ type:'text/html; charset=utf-8',body:signin },
  '/signin.css':{ type:'text/css; charset=utf-8',body:read(website,'signin.css') },
  '/signin.js':{ type:'application/javascript; charset=utf-8',body:read(website,'signin.js') },
  '/workspace/':{ type:'text/html; charset=utf-8',body:workspaceHtml },
  '/workspace/index.html':{ type:'text/html; charset=utf-8',body:workspaceHtml },
  '/workspace/workspace.css':{ type:'text/css; charset=utf-8',body:read(workspace,'workspace.css') },
  '/workspace/workspace.js':{ type:'application/javascript; charset=utf-8',body:read(workspace,'workspace.js') },
  '/workspace/lab-bill-formatter.js':{ type:'application/javascript; charset=utf-8',body:read(workspace,'lab-bill-formatter.js') },
  '/workspace/bwip-js-min.js':{ type:'application/javascript; charset=utf-8',body:read(workspace,'bwip-js-min.js') },
  '/workspace/bwip-js-LICENSE.txt':{ type:'text/plain; charset=utf-8',body:read(workspace,'bwip-js-LICENSE.txt') },
};
const files = {};
for (const name of fs.readdirSync(path.join(root,'cloud-portal'))) {
  if (name.endsWith('.mjs') && !name.endsWith('.test.mjs')) files[name] = fs.readFileSync(path.join(root,'cloud-portal',name)).toString('base64');
}
files['test-assets.mjs'] = Buffer.from(`export default ${JSON.stringify(assets)};`).toString('base64');
const schema = name => fs.readFileSync(path.join(root,'cloud-portal',name)).toString('base64');
process.stdout.write(JSON.stringify({files, schema:schema('management-schema.sql'), portalSchema:schema('schema.sql'), accounts, credentialsPath}));
