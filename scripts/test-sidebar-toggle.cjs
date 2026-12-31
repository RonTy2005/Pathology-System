const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

test("all signed-in workspaces receive the shared collapsible navigation", () => {
  const common = fs.readFileSync(path.join(__dirname, "../frontend/scripts/common.js"), "utf8");
  const styles = fs.readFileSync(path.join(__dirname, "../frontend/styles/app.css"), "utf8");
  assert.match(common, /function initialiseSidebarToggle/);
  assert.match(common, /SIDEBAR_COLLAPSE_KEY/);
  assert.match(styles, /body\.sidebar-collapsed \.app-shell/);

  for (const page of ["admin.html", "reception.html", "technician.html", "usg_technician.html", "ct_technician.html", "mri_technician.html", "diagnostic_technician.html"]) {
    const markup = fs.readFileSync(path.join(__dirname, "../frontend", page), "utf8");
    assert.match(markup, /scripts\/common\.js/);
    assert.match(markup, /class="app-shell"/);
    assert.match(markup, /class="sidebar"/);
  }
});

test("the shared sidebar draws its plus only when the business logo is absent", () => {
  const styles = fs.readFileSync(path.join(__dirname, "../frontend/styles/app.css"), "utf8");
  const common = fs.readFileSync(path.join(__dirname, "../frontend/scripts/common.js"), "utf8");
  assert.match(styles, /\.app-shell \.brand:not\(\.has-logo\)::before\s*\{[^}]*content:\s*"\+"/);
  assert.doesNotMatch(styles, /\.brand::before\s*\{[^}]*content:\s*"\+"/);
  assert.match(common, /classList\.toggle\("has-logo", validLogo\)/);
  assert.match(common, /logo\.addEventListener\("error",[^}]*classList\.remove\("has-logo"\)/);
});
