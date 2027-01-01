// Run with Electron on Windows. All shortcuts and simulated pins are temporary.
const { app, shell, nativeImage } = require('electron');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function check(root, server) {
  const name = server ? 'LabShield Server' : 'LabShield';
  const exe = path.join(root, name + '.exe');
  const icon = path.resolve(__dirname, '../desktop/assets/labshield-icon.ico');
  const pins = path.join(root, 'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar');
  fs.mkdirSync(pins, { recursive: true });
  fs.writeFileSync(exe, '');
  const desktop = path.join(root, name + '.lnk');
  const menu = path.join(root, name + ' menu.lnk');
  const pinned = path.join(pins, name + ' (2).lnk');
  const custom = path.join(pins, name + ' custom.lnk');
  const other = path.join(pins, name + ' other.lnk');
  const shortcut = { target: exe, cwd: root, args: '--autostart', description: 'Lab shortcut',
    appUserModelId: 'xyz.nexorawebstudios.labshield.' + (server ? 'server' : 'client') };
  assert.equal(nativeImage.createFromPath(icon).isEmpty(), false);
  assert.ok(shell.writeShortcutLink(desktop, { ...shortcut, icon: exe, iconIndex: 0 }));
  assert.ok(shell.writeShortcutLink(pinned, shortcut));
  assert.ok(shell.writeShortcutLink(custom, { ...shortcut, icon: process.execPath, iconIndex: 0 }));
  assert.ok(shell.writeShortcutLink(other, { ...shortcut, target: process.execPath }));
  const read = file => shell.readShortcutLink(file);
  const beforeCustom = read(custom), beforeOther = read(other);
  const repair = args => execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
    '-File', path.resolve(__dirname, '../desktop/refreshShortcutIcons.ps1'),
    '-ExecutablePath', exe, '-DesktopLink', desktop, '-MenuLink', menu, ...args,
  ], { windowsHide: true, timeout: 15000, env: { ...process.env, APPDATA: root } });

  repair([]);
  assert.equal(read(desktop).icon, icon);
  assert.notEqual(read(pinned).icon, icon);
  repair(['-CurrentUser']);
  for (const file of [desktop, pinned]) {
    const actual = read(file);
    for (const [key, value] of Object.entries({ ...shortcut, icon, iconIndex: 0 })) assert.equal(actual[key], value, key);
  }
  assert.equal(fs.existsSync(menu), false);
  assert.deepEqual(read(custom), beforeCustom);
  assert.deepEqual(read(other), beforeOther);
  const modified = fs.statSync(pinned).mtimeMs;
  repair(['-CurrentUser']);
  assert.equal(fs.statSync(pinned).mtimeMs, modified);
  console.log(name + ' desktop and pinned icons passed on ' + process.arch + ', Electron ' + process.versions.electron);
}

app.whenReady().then(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'LabShield icon test-'));
  try {
    check(root, false);
    check(root, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
