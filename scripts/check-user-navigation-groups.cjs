const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  await app.whenReady();
  const root = path.join(__dirname, '..');
  const common = fs.readFileSync(path.join(root, 'frontend/scripts/common.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'frontend/styles/app.css'), 'utf8');
  const start = common.indexOf('function syncSidebarNavigationGroups()');
  const end = common.indexOf('\nfunction initialiseSidebarToggle()', start);
  assert.ok(start >= 0 && end > start);
  const helper = common.slice(start, end);
  const win = new BrowserWindow({ show: false, width: 1200, height: 800 });
  try {
    for (const page of ['reception', 'technician', 'diagnostic_technician', 'ct_technician', 'mri_technician', 'usg_technician']) {
      const html = fs.readFileSync(path.join(root, `frontend/${page}.html`), 'utf8');
      const nav = html.match(/<nav class="sidebar-nav">[\s\S]*?<\/nav>/)?.[0];
      assert.ok(nav, page);
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<div class="app-shell"><aside class="sidebar"><div></div>${nav}</aside></div>`));
      await win.webContents.insertCSS(css);
      const result = await win.webContents.executeJavaScript(`
        window.setSidebarCollapsed = collapsed => document.body.classList.toggle('sidebar-collapsed', collapsed);
        ${helper}
        syncSidebarNavigationGroups();
        const groups = Array.from(document.querySelectorAll('[data-sidebar-group]'));
        const active = document.querySelector('.sidebar-nav a.active');
        const activeGroupOpen = !active || !active.closest('[data-sidebar-group]') || active.closest('[data-sidebar-group]').open;
        const hiddenEmpty = groups.every(group => group.hidden === !Array.from(group.querySelectorAll('a')).some(link => !link.hidden && link.style.display !== 'none'));
        const first = groups.find(group => !group.hidden);
        document.body.classList.add('sidebar-collapsed');
        first.open = false;
        first.querySelector('summary').click();
        const expands = !document.body.classList.contains('sidebar-collapsed') && first.open;
        const hiddenLink = document.querySelector('.sidebar-nav a[hidden]');
        let revealWorks = true;
        if (hiddenLink) {
          hiddenLink.hidden = false;
          syncSidebarNavigationGroups();
          revealWorks = !hiddenLink.closest('[data-sidebar-group]').hidden;
          hiddenLink.style.display = 'none';
          syncSidebarNavigationGroups();
          const parent = hiddenLink.closest('[data-sidebar-group]');
          revealWorks = revealWorks && (parent.hidden === !Array.from(parent.querySelectorAll('a')).some(link => !link.hidden && link.style.display !== 'none'));
        }
        ({ activeGroupOpen, hiddenEmpty, expands, revealWorks });
      `);
      assert.deepEqual(result, { activeGroupOpen: true, hiddenEmpty: true, expands: true, revealWorks: true }, page);
    }
    console.log('User workspace groups, permissions, active sections and compact navigation passed.');
  } finally { win.destroy(); app.quit(); }
}
main().catch(error => { console.error(error); app.exit(1); });
