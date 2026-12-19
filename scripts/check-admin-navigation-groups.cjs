const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'frontend/admin.html'), 'utf8');
  const source = fs.readFileSync(path.join(root, 'frontend/scripts/admin.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'frontend/styles/app.css'), 'utf8');
  const nav = html.match(/<nav class="sidebar-nav">[\s\S]*?<\/nav>/)?.[0];
  assert.ok(nav);
  const slice = (start, end) => {
    const first = source.indexOf(start), last = source.indexOf(end, first);
    assert.ok(first >= 0 && last > first);
    return source.slice(first, last);
  };
  const access = slice('function configureSectionAccess()', '\nasync function refreshCloudSyncStatus()');
  const active = slice('function setActiveNavLink(', '\nfunction updateWorkspaceEmptyState()');
  const init = slice('function initializeSectionNavigation()', '\nfunction formatActivityTimestamp(');
  const win = new BrowserWindow({show:false, width:1200, height:800});
  try {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<div class="app-shell"><aside class="sidebar"><div></div>${nav}</aside></div>`));
    await win.webContents.insertCSS(css);
    const result = await win.webContents.executeJavaScript(`
      window.mode = 'admin';
      window.isCatalogueWorkspaceUser = () => mode === 'catalog';
      window.canManageTests = () => true;
      window.hasPermission = permission => permission === 'manage_users' && mode === 'admin';
      window.isAdminRole = () => mode === 'admin';
      window.isSuperadminRole = () => false;
      window.canOpenWindow = hash => mode !== 'catalog' || hash === '#window-test-catalog';
      window.SUPERADMIN_ONLY_WINDOWS = new Set(['#window-business-settings']);
      window.ADMIN_ONLY_WINDOWS = new Set(['#window-daily-patient-review','#window-track-patient','#window-track-activity','#window-track-user']);
      window.sectionNavigationInitialized = false;
      window.setSidebarCollapsed = collapsed => document.body.classList.toggle('sidebar-collapsed', collapsed);
      window.openTaskWindow = hash => { window.opened = hash; setActiveNavLink(hash); };
      window.closeTaskWindow = () => {};
      ${access}
      ${active}
      ${init}
      initializeSectionNavigation();
      const groups = Array.from(document.querySelectorAll('.admin-nav-group'));
      const labels = groups.map(group => group.querySelector('summary').textContent);
      const patient = groups.find(group => group.querySelector('summary').textContent === 'Patients');
      const teamHasUserTracking = !!groups.find(group => group.querySelector('summary').textContent === 'Team').querySelector('a[href="#window-track-user"]');
      patient.querySelector('summary').click();
      patient.querySelector('a[href="#window-track-patient"]').click();
      const openedPatient = window.opened === '#window-track-patient' && patient.open;
      const businessHidden = document.querySelector('#adminTestCatalogLink').hidden === false && document.querySelector('[href="#window-business-settings"]').hidden;
      setSidebarCollapsed(true); patient.open = false; patient.querySelector('summary').click();
      const expandedFromCompact = !document.body.classList.contains('sidebar-collapsed') && patient.open;
      window.mode = 'catalog'; configureSectionAccess(); setActiveNavLink('#window-test-catalog');
      const visibleGroups = groups.filter(group => !group.hidden).map(group => group.querySelector('summary').textContent);
      const catalogueOpen = document.querySelector('#adminTestCatalogLink').closest('details').open;
      ({labels, openedPatient, businessHidden, expandedFromCompact, visibleGroups, catalogueOpen, teamHasUserTracking});
    `);
    assert.deepEqual(result.labels, ['Patients','Team','Finance','Setup','Activity']);
    assert.equal(result.openedPatient, true);
    assert.equal(result.businessHidden, true);
    assert.equal(result.expandedFromCompact, true);
    assert.deepEqual(result.visibleGroups, ['Setup']);
    assert.equal(result.catalogueOpen, true);
    assert.equal(result.teamHasUserTracking, true);
    await win.setSize(900, 600);
    const narrow = await win.webContents.executeJavaScript(`document.querySelector('#adminTestCatalogLink').getBoundingClientRect().width > 0`);
    assert.equal(narrow, true);
    console.log('Grouped admin navigation, access rules, compact sidebar and narrow view passed.');
  } finally { win.destroy(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
