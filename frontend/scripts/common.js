const API = {
  async request(path, options = {}) {
    const token = localStorage.getItem("labToken");
    const headers = {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    };

    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const response = await fetch(path, { ...options, headers });
    const contentType = response.headers.get("content-type") || "";

    if (!response.ok) {
      let errorBody;
      if (contentType.includes("application/json")) {
        errorBody = await response.json();
      } else {
        const responseText = await response.text();
        const missingRoute = /Cannot (?:GET|POST|PATCH|PUT|DELETE)\s+([^<\s]+)/i.test(responseText);
        errorBody = {
          message: missingRoute
            ? "The app server needs to be restarted to finish applying this update."
            : responseText,
        };
      }

      if (response.status === 401 && path !== "/api/auth/login") {
        clearSession();
        if (!window.location.pathname.endsWith("login.html")) {
          window.location.href = "login.html?session=expired";
        }
        throw new Error("Your session expired. Please sign in again.");
      }

      if (response.status === 423 && errorBody.code === "SUBSCRIPTION_EXPIRED") {
        const user = getUser();
        if (user?.role === "superadmin") {
          localStorage.setItem("labSubscriptionExpired", "1");
          if (!window.location.pathname.endsWith("subscription.html")) {
            window.location.href = "subscription.html";
          }
        } else {
          clearSession();
          if (!window.location.pathname.endsWith("login.html")) {
            window.location.href = "login.html?subscription=expired";
          }
        }
      }

      throw new Error(errorBody.message || "Request failed");
    }

    if (contentType.includes("application/json")) {
      return response.json();
    }

    return response.text();
  },
};

// Enables keyboard selection for the application's custom autocomplete lists.
// Native datalist controls vary substantially across the supported Windows
// browsers, so these explicit suggestion panels need their own interaction.
function bindAutocompleteKeyboardNavigation(input, container, options = {}) {
  if (!input || !container || input.dataset.autocompleteKeyboardBound === "true") return;
  input.dataset.autocompleteKeyboardBound = "true";
  const itemSelector = options.itemSelector || "button.result-btn, .autocomplete-item";
  let activeIndex = -1;

  const getItems = () => Array.from(container.querySelectorAll(itemSelector))
    .filter((item) => !item.hidden && !item.disabled);
  const setActive = (index) => {
    const items = getItems();
    activeIndex = items.length ? Math.max(-1, Math.min(index, items.length - 1)) : -1;
    items.forEach((item, itemIndex) => {
      const active = itemIndex === activeIndex;
      item.classList.toggle("keyboard-active", active);
      item.setAttribute("aria-selected", String(active));
      if (active) item.scrollIntoView?.({ block: "nearest" });
    });
  };

  input.addEventListener("input", () => setActive(-1));
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const items = getItems();
    if (!items.length) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const next = activeIndex < 0
        ? (direction > 0 ? 0 : items.length - 1)
        : (activeIndex + direction + items.length) % items.length;
      setActive(next);
      return;
    }

    if (event.key === "Enter" && activeIndex >= 0 && items[activeIndex]) {
      event.preventDefault();
      event.stopPropagation();
      const selected = items[activeIndex];
      setActive(-1);
      selected.click();
    }
  });
}

// Enter advances through registration fields; autocomplete may consume Enter
// first to select a highlighted patient, doctor, or test.
function bindNewVisitEnterNavigation(form) {
  if (!form || form.dataset.enterNavigationBound === 'true') return;
  form.dataset.enterNavigationBound = 'true';
  const fieldOrder = [
    '#patientName', '#patientPhone', '#patientAge', '#patientGender', '#registrationTime',
    '#sampleSource', '#associateSelectNew', '#doctorSearch', '#testSearch',
    '#outsideTestName', '#outsideTestPrice', '#outsideLabName', '#addOutsideTestBtn',
    '#discount', '#amountPaid', '#paymentMode', 'button[type="submit"]',
  ];
  form.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Enter' || event.repeat || event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
    const index = fieldOrder.findIndex(selector => target.matches(selector));
    if (index < 0) return;
    const next = fieldOrder.slice(index + 1).map(selector => form.querySelector(selector))
      .find(element => element && !element.disabled && !element.closest('[hidden]') && element.getClientRects().length);
    if (!next) return;
    event.preventDefault();
    next.focus();
    if (next instanceof HTMLInputElement && ['number', 'text', 'tel'].includes(next.type)) next.select();
  });
}

// Tab moves to the previous entry field; Enter advances where a form has not
// supplied its own handling. Buttons and rich-text editors keep native keys.
function bindEntryFieldKeyboardNavigation(root = document) {
  if (root.documentElement?.dataset.entryFieldKeyboardBound === 'true') return;
  if (root.documentElement) root.documentElement.dataset.entryFieldKeyboardBound = 'true';
  root.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'Tab' && event.key !== 'Enter') return;
    const target = event.target;
    if (!target?.matches?.('input:not([type="hidden"]), textarea, select, button')) return;
    if (event.key === 'Enter' && target.matches('textarea, button, input[type="file"], input[type="checkbox"], input[type="radio"], input[type="button"], input[type="submit"], input[type="reset"]')) return;
    const resultDetails = target.closest('#resultsVisitDetails, #visitDetails, #patientVisitDetails');
    const scope = resultDetails?.closest('article') || resultDetails || target.closest('form') || target.closest('article, section');
    if (!scope) return;
    const fields = Array.from(scope.querySelectorAll('input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]), textarea, select'))
      .filter(field => !field.disabled && !field.readOnly && !field.matches('[data-visit-price]')
        && (!['collectionFee', 'editCollectionFee'].includes(field.id) || field === target)
        && !field.closest('[hidden], [inert]') && field.getClientRects().length);
    const index = fields.indexOf(target);
    const next = event.key === 'Tab'
      ? fields.filter(field => Boolean(field.compareDocumentPosition(target) & 4)).pop()
      : fields[index + 1];
    if (!next || (event.key === 'Enter' && index < 0)) return;
    event.preventDefault();
    next.focus();
    if (next.matches('input[type="text"], input[type="number"], input[type="tel"], input:not([type])')) next.select?.();
  });
}

function armNextReportEntry(container) {
  if (!container) return;
  if (container.dataset.nextReportEntryBound !== 'true') {
    container.dataset.nextReportEntryBound = 'true';
    container.addEventListener('keydown', event => {
      if (event.target !== container || event.key !== 'Enter' || event.repeat || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      const field = Array.from(container.querySelectorAll('[data-culture-format], [data-widal-choice], [data-parameter-row] input:not([type=checkbox]), [data-parameter-row] textarea'))
        .find(input => !input.disabled && !input.readOnly && input.getClientRects().length);
      if (!field) return;
      event.preventDefault();
      field.focus();
    });
  }
  container.tabIndex = -1;
  container.focus();
}

bindEntryFieldKeyboardNavigation();

const DEFAULT_BUSINESS_NAME = "Your Diagnostic Centre";
const BRANDING_UPDATED_KEY = "labshield.branding.updated";
let currentBusinessName = DEFAULT_BUSINESS_NAME;

if (window.labLmsDesktop) {
  document.documentElement.classList.add("labshield-desktop");
  if (window.labLmsDesktop.legacyWindows) document.documentElement.classList.add("labshield-legacy-windows");
}

// Windows 7-era display drivers can retain blank compositor tiles after a
// large page is scrolled.  The desktop shell can request a native repaint;
// wait until scrolling stops so this is imperceptible during normal use.
function enableDesktopScrollRepaintRecovery() {
  if (!window.labLmsDesktop?.legacyWindows || !window.labLmsDesktop.requestRepaint) return;
  let repaintTimer = null;
  const requestRepaint = () => {
    if (document.hidden) return;
    window.labLmsDesktop.requestRepaint();
  };
  const queueRepaint = () => {
    if (repaintTimer) window.clearTimeout(repaintTimer);
    repaintTimer = window.setTimeout(() => {
      repaintTimer = null;
      requestRepaint();
    }, 250);
  };

  window.addEventListener("scroll", queueRepaint, { passive: true });
  document.addEventListener("scroll", queueRepaint, { capture: true, passive: true });
  window.addEventListener("focus", requestRepaint);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) requestRepaint();
  });
}

enableDesktopScrollRepaintRecovery();

// Search operates on the full catalogue. In lightweight mode, only create
// cards as the user approaches them in the scrollable list.
const catalogueObservers = new WeakMap();
function renderCatalogueList(list, items, renderItem) {
  catalogueObservers.get(list)?.disconnect();
  catalogueObservers.delete(list);
  const chunk = 40;
  if (!document.documentElement.classList.contains('labshield-lightweight') ||
      items.length <= chunk || typeof IntersectionObserver === 'undefined') {
    list.innerHTML = items.map(renderItem).join('');
    return;
  }
  list.replaceChildren();
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'secondary-btn';
  more.textContent = 'Show more tests';
  list.append(more);
  let offset = 0;
  const append = () => {
    if (more.parentElement !== list) return;
    more.insertAdjacentHTML('beforebegin', items.slice(offset, offset + chunk).map(renderItem).join(''));
    offset += chunk;
    if (offset >= items.length) {
      observer.disconnect();
      catalogueObservers.delete(list);
      more.remove();
    }
  };
  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) append();
  }, { root: list, rootMargin: '0px 0px 300px' });
  catalogueObservers.set(list, observer);
  more.addEventListener('click', append);
  append();
  observer.observe(more);
}

function getBusinessName() {
  return currentBusinessName;
}

let currentBusinessLogoDataUrl = null;

function applyBusinessBrandToElement(element) {
  if (!element) return;
  const isSidebarBrand = element.classList.contains("brand") && Boolean(element.closest(".sidebar"));
  if (!isSidebarBrand) {
    element.textContent = currentBusinessName;
    return;
  }
  element.textContent = "";
  const validLogo = typeof currentBusinessLogoDataUrl === "string"
    && /^data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,/i.test(currentBusinessLogoDataUrl);
  element.classList.toggle("has-logo", validLogo);
  if (validLogo) {
    const logo = document.createElement("img");
    logo.className = "sidebar-business-logo";
    logo.addEventListener("error", () => {
      if (logo.parentElement !== element) return;
      logo.remove();
      element.classList.remove("has-logo");
    }, { once: true });
    logo.src = currentBusinessLogoDataUrl;
    logo.alt = `${currentBusinessName} logo`;
    element.append(logo);
  }
  const label = document.createElement("span");
  label.className = "sidebar-brand-name";
  label.textContent = currentBusinessName;
  element.append(label);
}

function setBusinessName(value) {
  const nextBusinessName = String(value || "").trim() || DEFAULT_BUSINESS_NAME;
  currentBusinessName = nextBusinessName;
  document.querySelectorAll(".brand, [data-business-name]").forEach(applyBusinessBrandToElement);
  return currentBusinessName;
}

function setBusinessLogo(dataUrl, businessName = currentBusinessName) {
  currentBusinessLogoDataUrl = typeof dataUrl === "string" && dataUrl.trim() ? dataUrl.trim() : null;
  setBusinessName(businessName);
}

async function loadBusinessBranding() {
  try {
    const response = await fetch("/api/settings/branding");
    if (!response.ok) return;
    const settings = await response.json();
    setBusinessLogo(settings.businessLogoDataUrl, settings.businessName);
  } catch (_error) {
    // Keep the installed default visible if branding cannot be loaded.
  }
}

loadBusinessBranding();

// Other windows on this device reload the saved branding without storing the image locally.
window.addEventListener("storage", event => {
  if (event.key === BRANDING_UPDATED_KEY && document.querySelector(".sidebar .brand")) {
    loadBusinessBranding();
  }
});

// Every signed-in workspace shares the same app shell.  Keep its navigation
// available but collapsible, including on technician-only pages, without
// duplicating a toggle button in each role-specific HTML file.
const SIDEBAR_COLLAPSE_KEY = "labshield.sidebar.collapsed";

function setSidebarCollapsed(collapsed) {
  document.body.classList.toggle("sidebar-collapsed", collapsed);
  const button = document.getElementById("sidebarToggle");
  if (button) {
    const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
    button.setAttribute("aria-expanded", String(!collapsed));
    button.setAttribute("aria-label", label);
    button.title = label;
  }
  try { localStorage.setItem(SIDEBAR_COLLAPSE_KEY, collapsed ? "1" : "0"); } catch (_error) { /* Storage can be unavailable in private mode. */ }
}

// Keep groups in sync with the links the current user is allowed to see.
function syncSidebarNavigationGroups() {
  document.querySelectorAll('[data-sidebar-group]').forEach((group) => {
    const visibleLinks = Array.from(group.querySelectorAll('a')).filter((link) =>
      !link.hidden && link.style.display !== 'none');
    group.hidden = visibleLinks.length === 0;
    if (visibleLinks.some((link) => link.classList.contains('active'))) group.open = true;
    const summary = group.querySelector('summary');
    if (summary && !summary.dataset.sidebarGroupBound) {
      summary.dataset.sidebarGroupBound = 'true';
      summary.addEventListener('click', (event) => {
        if (document.body.classList.contains('sidebar-collapsed')) {
          event.preventDefault();
          setSidebarCollapsed(false);
          group.open = true;
        }
      });
    }
  });
}

function initialiseSidebarToggle() {
  if (document.documentElement.classList.contains("patient-management-embed")) return;
  const shell = document.querySelector(".app-shell");
  const sidebar = shell?.querySelector(":scope > .sidebar");
  const header = sidebar?.querySelector(":scope > div:first-child");
  if (!shell || !sidebar || !header || document.getElementById("sidebarToggle")) return;

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.id = "sidebarToggle";
  toggle.className = "sidebar-toggle";
  toggle.innerHTML = '<span class="sidebar-toggle-icon" aria-hidden="true"></span>';
  sidebar.classList.add("sidebar-with-toggle");
  header.appendChild(toggle);

  sidebar.querySelectorAll(".sidebar-nav a").forEach((link) => {
    const label = link.textContent.trim();
    if (label) {
      link.dataset.sidebarLabel = label;
      link.setAttribute("title", label);
    }
  });
  const logout = sidebar.querySelector("#logoutBtn");
  if (logout && !logout.title) logout.title = "Logout";

  let collapsed = false;
  try { collapsed = localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === "1"; } catch (_error) { /* use expanded navigation */ }
  setSidebarCollapsed(collapsed);
  toggle.addEventListener("click", () => setSidebarCollapsed(!document.body.classList.contains("sidebar-collapsed")));
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initialiseSidebarToggle, { once: true });
} else {
  initialiseSidebarToggle();
}

// Keep split workspaces adjustable without changing their content or grid areas.
function initialiseResizableSplits() {
  document.querySelectorAll('.two-column, .imaging-report-maker-layout, [data-resizable-split]').forEach((layout, index) => {
    const panes = Array.from(layout.children);
    if (panes.length !== 2 || layout.dataset.splitReady) return;
    layout.dataset.splitReady = 'true';
    layout.classList.add('resizable-split');
    const key = `labshield.split.${location.pathname}.${layout.closest('[id]')?.id || index}.${index}`;
    const handle = document.createElement('div');
    handle.className = 'split-divider';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', 'Resize left and right sections');
    handle.title = 'Drag to resize sections. Double-click to reset.';
    layout.appendChild(handle);
    let saved;
    try { saved = Number(localStorage.getItem(key)); } catch (_) { /* Optional preference. */ }
    if (saved >= 15 && saved <= 85) {
      layout.style.setProperty('--split-columns', `minmax(0, ${saved}fr) minmax(0, ${100 - saved}fr)`);
      layout.classList.add('split-adjusted');
    }

    function updateHandle() {
      const box = layout.getBoundingClientRect();
      const visible = panes.map(pane => pane.getBoundingClientRect()).sort((a, b) => a.left - b.left);
      const sideBySide = box.width > 0 && visible[0].width > 0 && visible[1].left >= visible[0].right - 1;
      handle.hidden = !sideBySide;
      if (!sideBySide) return;
      const position = (visible[0].right + visible[1].left) / 2 - box.left;
      handle.style.left = `${position}px`;
      handle.setAttribute('aria-valuenow', String(Math.round(position / box.width * 100)));
      handle.setAttribute('aria-valuemin', '15');
      handle.setAttribute('aria-valuemax', '85');
    }
    function resize(clientX, persist = false) {
      const box = layout.getBoundingClientRect();
      if (!box.width) return;
      const gap = parseFloat(getComputedStyle(layout).columnGap) || 0;
      const usable = Math.max(1, box.width - gap);
      const min = Math.min(240, usable * 0.3);
      const width = Math.max(min, Math.min(usable - min, clientX - box.left - gap / 2));
      const percent = Math.round(width / usable * 1000) / 10;
      layout.style.setProperty('--split-columns', `minmax(0, ${percent}fr) minmax(0, ${100 - percent}fr)`);
      layout.classList.add('split-adjusted');
      if (persist) { try { localStorage.setItem(key, String(percent)); } catch (_) { /* Optional preference. */ } }
      updateHandle();
    }
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      document.body.classList.add('resizing-split');
    });
    handle.addEventListener('pointermove', event => {
      if (handle.hasPointerCapture(event.pointerId)) resize(event.clientX);
    });
    handle.addEventListener('pointerup', event => {
      if (!handle.hasPointerCapture(event.pointerId)) return;
      resize(event.clientX, true);
      handle.releasePointerCapture(event.pointerId);
      document.body.classList.remove('resizing-split');
    });
    handle.addEventListener('lostpointercapture', () => document.body.classList.remove('resizing-split'));
    handle.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const center = handle.getBoundingClientRect().left + handle.offsetWidth / 2;
      resize(center + (event.key === 'ArrowRight' ? 20 : -20), true);
    });
    handle.addEventListener('dblclick', () => {
      layout.classList.remove('split-adjusted');
      layout.style.removeProperty('--split-columns');
      try { localStorage.removeItem(key); } catch (_) { /* Optional preference. */ }
      updateHandle();
    });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(updateHandle).observe(layout);
    // Hidden workspaces have no geometry until opened. MutationObserver also
    // covers older Windows browsers that do not provide ResizeObserver.
    if (typeof MutationObserver !== 'undefined') {
      const visibilityObserver = new MutationObserver(updateHandle);
      for (let ancestor = layout; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        visibilityObserver.observe(ancestor, { attributes: true, attributeFilter: ['hidden'] });
      }
    }
    window.addEventListener('resize', updateHandle);
    updateHandle();
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialiseResizableSplits, { once: true });
else initialiseResizableSplits();

// Keep the current workspace visible during a brief client/server LAN outage.
// Electron reports the connection state without reloading the page.
function showDesktopConnectionStatus(status) {
  const existing = document.getElementById("desktopConnectionWarning");
  if (status?.phase !== "offline") {
    existing?.remove();
    return;
  }
  if (!document.body) return;
  const warning = existing || document.createElement("div");
  warning.id = "desktopConnectionWarning";
  warning.className = "desktop-connection-warning";
  warning.setAttribute("role", "status");
  warning.textContent = status.message || "Connection interrupted. This screen will stay open and reconnect automatically.";
  if (!existing) document.body.appendChild(warning);
}

if (window.labLmsConnection?.onStatusChanged) {
  window.labLmsConnection.onStatusChanged(showDesktopConnectionStatus);
  window.labLmsConnection.getStatus().then(showDesktopConnectionStatus).catch(() => {});
}

function saveSession(data) {
  localStorage.setItem("labToken", data.token);
  localStorage.setItem("labUser", JSON.stringify(data.user));
  if (data.setupRequired) {
    localStorage.setItem("labSetupRequired", "1");
  } else {
    localStorage.removeItem("labSetupRequired");
  }
  if (data.subscriptionExpired) {
    localStorage.setItem("labSubscriptionExpired", "1");
  } else {
    localStorage.removeItem("labSubscriptionExpired");
  }
}

function getUser() {
  const raw = localStorage.getItem("labUser");
  return raw ? JSON.parse(raw) : null;
}

let sessionUserRefresh = null;
function refreshSessionUser() {
  if (!localStorage.getItem("labToken")) return Promise.resolve({ user: null, changed: false });
  if (!sessionUserRefresh) {
    sessionUserRefresh = API.request("/api/auth/me").then(({ user }) => {
      const previous = getUser();
      // API responses can return the same permission items in a different
      // order. Canonicalize them before comparison so normal navigation never
      // looks like an access update and triggers an unnecessary page reload.
      const accessSnapshot = (value) => JSON.stringify({
        role: value?.role || "",
        diagnosticModalities: [...(value?.diagnosticModalities || [])].sort(),
        permissions: [...new Set(Array.isArray(value?.permissions) ? value.permissions : [])].sort(),
        accessControls: Object.fromEntries(Object.entries(value?.accessControls || {}).sort(([left], [right]) => left.localeCompare(right))),
      });
      const changed = accessSnapshot(previous) !== accessSnapshot(user);
      if (changed) localStorage.setItem("labUser", JSON.stringify(user));
      return { user, changed };
    }).finally(() => { sessionUserRefresh = null; });
  }
  return sessionUserRefresh;
}

function clearSession() {
  localStorage.removeItem("labToken");
  localStorage.removeItem("labUser");
  localStorage.removeItem("labSetupRequired");
  localStorage.removeItem("labSubscriptionExpired");
}

function hasPermission(permission) {
  const user = getUser();
  if (!user || !Array.isArray(user.permissions)) return false;
  return user.permissions.includes(permission);
}

// Pages shared by technicians deliberately keep optional workspace links in
// the markup.  Reveal them only after checking the permissions in the active
// session, rather than relying on a role-specific hard-coded sidebar.
function showPermissionNavigation() {
  const user = getUser();
  const permissions = new Set(Array.isArray(user?.permissions) ? user.permissions : []);
  const hasEveryPermission = (value) => String(value || "")
    .split(",")
    .map((permission) => permission.trim())
    .filter(Boolean)
    .every((permission) => permissions.has(permission));
  const hasAnyPermission = (value) => String(value || "")
    .split(",")
    .map((permission) => permission.trim())
    .filter(Boolean)
    .some((permission) => permissions.has(permission));

  document.querySelectorAll("[data-requires-permissions]").forEach((element) => {
    element.hidden = !hasEveryPermission(element.dataset.requiresPermissions);
  });
  document.querySelectorAll("[data-requires-any-permission]").forEach((element) => {
    element.hidden = !hasAnyPermission(element.dataset.requiresAnyPermission);
  });
  syncSidebarNavigationGroups();
}

// Diagnostic technicians can use reception functions when those permissions
// are granted. Keep their own queue and report-writing workspace in that
// sidebar too, so opening Billing/Reports never appears to remove it.
function ensureDiagnosticWorkspaceNavigation(user = getUser()) {
  if (!window.location.pathname.endsWith("reception.html")) return;
  const workspaceByRole = {
    diagnostic_technician: { href: "diagnostic_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "Study Queue", reports: "Prepare Reports" },
    // Overview is deliberately an in-page Reception workspace. It prevents a
    // technician from leaving Reception just to see their department totals.
    usg_technician: { href: "usg_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "USG Scan Queue", reports: "Prepare USG Reports" },
    ct_technician: { href: "ct_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "CT Scan Queue", reports: "Prepare CT Reports" },
    mri_technician: { href: "mri_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "MRI Scan Queue", reports: "Prepare MRI Reports" },
    xray_technician: { href: "diagnostic_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "X-Ray Study Queue", reports: "Prepare X-Ray Reports" },
    ncv_technician: { href: "diagnostic_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "NCV Study Queue", reports: "Prepare NCV Reports" },
    pft_technician: { href: "diagnostic_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "PFT / Spirometry Queue", reports: "Prepare PFT Reports" },
    cardiology_technician: { href: "diagnostic_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "Cardiology Study Queue", reports: "Prepare Cardiology Reports" },
    uroflowmetry_technician: { href: "diagnostic_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "Uroflowmetry Queue", reports: "Prepare Uroflowmetry Reports" },
    eeg_technician: { href: "diagnostic_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "EEG Study Queue", reports: "Prepare EEG Reports" },
    endoscopy_technician: { href: "diagnostic_technician.html", overview: "Overview", overviewHref: "#technician-overview", queue: "Endoscopy Study Queue", reports: "Prepare Endoscopy Reports" },
  };
  const workspace = workspaceByRole[user?.role];
  const navigation = document.querySelector(".sidebar-nav");
  if (!workspace || !navigation || navigation.querySelector("[data-diagnostic-workspace-link]")) return;

  const queueLink = document.createElement("a");
  queueLink.href = workspace.href;
  queueLink.dataset.diagnosticWorkspaceLink = "queue";
  queueLink.textContent = workspace.queue;
  const reportLink = document.createElement("a");
  reportLink.href = `${workspace.href}#report-maker`;
  reportLink.dataset.diagnosticWorkspaceLink = "report-maker";
  reportLink.textContent = workspace.reports;
  const overviewLink = workspace.overview && document.createElement("a");
  if (overviewLink) {
    overviewLink.href = workspace.overviewHref || `${workspace.href}#overview`;
    overviewLink.dataset.diagnosticWorkspaceLink = "overview";
    overviewLink.textContent = workspace.overview;
  }
  const diagnosticNavigation = navigation.querySelector('[data-diagnostic-group] .admin-nav-group-links') || navigation;
  diagnosticNavigation.prepend(reportLink);
  diagnosticNavigation.prepend(queueLink);
  if (overviewLink) diagnosticNavigation.prepend(overviewLink);
}

// html2pdf temporarily places full-screen capture nodes in the application
// document. If a browser download is cancelled or interrupted, an orphaned
// transparent layer can remain above the workspace and stop fields receiving
// focus. Never remove it during an active export; clear it once an export has
// finished and when a long-running desktop session returns to the foreground.
let activeBrowserPdfExports = 0;
function clearStaleBrowserPdfLayers() {
  if (activeBrowserPdfExports > 0) return;
  document.querySelectorAll(".html2pdf__overlay, .html2pdf__container").forEach((element) => element.remove());
}

function beginBrowserPdfExport() {
  activeBrowserPdfExports += 1;
  return () => {
    activeBrowserPdfExports = Math.max(0, activeBrowserPdfExports - 1);
    clearStaleBrowserPdfLayers();
  };
}

function recoverInputFocusFromStalePdfLayer(event) {
  if (activeBrowserPdfExports > 0) return;
  const clickedLayer = event.target?.closest?.(".html2pdf__overlay, .html2pdf__container");
  if (!clickedLayer) return;

  const clientX = event.clientX;
  const clientY = event.clientY;
  clearStaleBrowserPdfLayers();
  const intendedField = document.elementFromPoint(clientX, clientY);
  if (intendedField?.matches?.('input:not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), [contenteditable="true"]')) {
    event.preventDefault();
    intendedField.focus({ preventScroll: true });
  }
}

window.addEventListener("focus", clearStaleBrowserPdfLayers);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) clearStaleBrowserPdfLayers();
});
document.addEventListener("pointerdown", recoverInputFocusFromStalePdfLayer, true);

function initializeTestCatalogueModal() {
  if (document.getElementById("testCatalogueModal")) return;

  const launchers = Array.from(document.querySelectorAll('[data-test-catalog-launcher], a[href="#test-catalog"]'));
  if (!launchers.length) return;

  const modal = document.createElement("div");
  modal.id = "testCatalogueModal";
  modal.className = "test-catalogue-modal";
  modal.hidden = true;
  modal.innerHTML = `
    <div class="test-catalogue-modal-backdrop" data-close-test-catalogue></div>
    <section class="test-catalogue-modal-dialog" role="dialog" aria-modal="true" aria-label="Test Catalogue">
      <header class="test-catalogue-modal-header">
        <div>
          <div class="eyebrow">Test Catalogue</div>
          <h2>Lab tests and parameters</h2>
        </div>
        <button class="ghost-btn" type="button" data-close-test-catalogue>Close</button>
      </header>
      <iframe class="test-catalogue-modal-frame" title="Test Catalogue" data-test-catalogue-frame></iframe>
    </section>
  `;
  document.body.appendChild(modal);

  const frame = modal.querySelector("[data-test-catalogue-frame]");
  const close = () => {
    modal.hidden = true;
    document.body.classList.remove("test-catalogue-modal-open");
    if (frame) frame.removeAttribute("src");
  };
  const open = () => {
    if (frame && !frame.getAttribute("src")) {
      frame.src = "admin.html?catalogOnly=1#window-test-catalog";
    }
    modal.hidden = false;
    document.body.classList.add("test-catalogue-modal-open");
  };

  launchers.forEach((launcher) => {
    launcher.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      open();
    });
  });
  modal.querySelectorAll("[data-close-test-catalogue]").forEach((button) => {
    button.addEventListener("click", close);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !modal.hidden) close();
  });
}

function hasAccessControl(control) {
  const user = getUser();
  if (!user || !user.accessControls) return false;
  return !!user.accessControls[control];
}

function isAdministrativeRole(role = getUser()?.role) {
  return role === "superadmin" || role === "admin";
}

function hasRoleAccess(allowedRoles, role = getUser()?.role) {
  return allowedRoles.includes(role) || (allowedRoles.includes("admin") && isAdministrativeRole(role));
}

function protectPage(allowedRoles) {
  const user = getUser();
  if (!user) {
    window.location.href = "login.html";
    return null;
  }

  if (allowedRoles && allowedRoles.length > 0 && !hasRoleAccess(allowedRoles, user.role)) {
    window.location.href = "login.html";
    return null;
  }

  refreshSessionUser()
    .then(({ user: refreshedUser, changed }) => {
      if (!changed) return;
      // Apply an access update in place. Reloading here caused a visible
      // second refresh every time a technician switched between their own
      // department workspace and a permitted Reception tab.
      ensureDiagnosticWorkspaceNavigation(refreshedUser);
      showPermissionNavigation();
      document.dispatchEvent(new CustomEvent("labshield:session-updated", { detail: { user: refreshedUser } }));
      if (allowedRoles?.length && !hasRoleAccess(allowedRoles, refreshedUser?.role)) {
        window.location.href = refreshedUser?.role === "diagnostic_technician"
          ? getRoleHome(refreshedUser.role, refreshedUser)
          : "login.html";
      }
    })
    .catch(() => {});

  if (user.role === "superadmin" && localStorage.getItem("labSetupRequired") === "1"
    && !window.location.pathname.endsWith("setup.html")) {
    window.location.href = "setup.html";
    return null;
  }

  if (user.role === "superadmin"
    && localStorage.getItem("labSubscriptionExpired") === "1"
    && !window.location.pathname.endsWith("subscription.html")
    && !window.location.pathname.endsWith("setup.html")) {
    window.location.href = "subscription.html";
    return null;
  }

  // Covers an existing browser session after the app has been newly installed
  // or restored from a backup, where the setup flag was not stored locally.
  if (user.role === "superadmin" && !window.location.pathname.endsWith("setup.html")) {
    API.request("/api/settings/business")
      .then((settings) => {
        if (settings && !settings.setupCompleted) {
          localStorage.setItem("labSetupRequired", "1");
          window.location.href = "setup.html";
        }
      })
      .catch(() => {});
  }

  const currentUser = document.getElementById("currentUser");
  if (currentUser) {
    currentUser.textContent = `Welcome, ${user.username}!`;
  }

  const logoutBtn = document.getElementById("logoutBtn");
  if (logoutBtn) {
    logoutBtn.addEventListener("click", async () => {
      try {
        await API.request("/api/auth/logout", { method: "POST" });
      } catch (_error) {
        // ignore
      } finally {
        clearSession();
        window.location.href = "login.html";
      }
    });
  }

  ensureDiagnosticWorkspaceNavigation(user);
  showPermissionNavigation();

  const pageName = window.location.pathname.split("/").pop();
  const sidebarNav = document.querySelector(".sidebar-nav");
  if (sidebarNav && !sidebarNav.querySelector('[data-profile-link]')) {
    const profileLink = document.createElement("a");
    profileLink.href = "profile.html";
    profileLink.dataset.profileLink = "true";
    profileLink.dataset.sidebarLabel = "My profile";
    profileLink.title = "My profile";
    profileLink.textContent = "My profile";
    sidebarNav.appendChild(profileLink);

    let collectionLink;
    if (hasPermission("assign_collection_cases") && !sidebarNav.querySelector("[data-collection-request-launcher]")) {
      collectionLink = document.createElement("a");
      collectionLink.href = "collection-requests.html";
      collectionLink.dataset.collectionRequestLauncher = "true";
      collectionLink.dataset.requiresPermissions = "assign_collection_cases";
      collectionLink.textContent = "Assign collection cases";
      sidebarNav.appendChild(collectionLink);
    }
    let associateLink;
    if (pageName !== "admin.html") {
      associateLink = document.createElement("a");
      associateLink.href = "admin.html#window-associate-setup";
      associateLink.dataset.requiresPermissions = "manage_associates";
      associateLink.textContent = "Manage Associates";
      associateLink.hidden = !hasPermission("manage_associates");
      const setup = sidebarNav.querySelector("#navTestCatalog")?.parentElement || sidebarNav;
      setup.appendChild(associateLink);
      syncSidebarNavigationGroups();
    }
    const main = document.querySelector(".app-shell > main");
    if (main) {
      const workspace = document.createElement("div");
      workspace.className = "profile-workspace";
      workspace.hidden = true;
      const frame = document.createElement("iframe");
      frame.className = "profile-workspace-frame";
      workspace.appendChild(frame);
      main.appendChild(workspace);
      const closeWorkspace = () => {
        workspace.hidden = true;
        main.classList.remove("profile-workspace-active");
        profileLink.classList.remove("active");
        collectionLink?.classList.remove("active");
        associateLink?.classList.remove("active");
      };
      const openWorkspace = (activeLink, title, url) => {
        frame.title = title;
        frame.src = url;
        workspace.hidden = false;
        main.classList.add("profile-workspace-active");
        sidebarNav.querySelectorAll("a").forEach((item) => item.classList.toggle("active", item === activeLink));
        window.scrollTo(0, 0);
      };
      window.openLabShieldProfile = (userId = null) => {
        const query = new URLSearchParams({ embedded: "1" });
        if (userId !== null && /^\d+$/.test(String(userId))) query.set("user", String(userId));
        openWorkspace(profileLink, "Profile settings", `profile.html?${query.toString()}`);
      };
      profileLink.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        window.openLabShieldProfile();
      });
      const bindWorkspace = (link, url) => {
        if (!link) return;
        link.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!hasPermission(link.dataset.requiresPermissions) || link.classList.contains("active")) return;
          openWorkspace(link, link.textContent, url);
        });
        document.addEventListener("labshield:session-updated", () => {
          if (link.classList.contains("active") && !hasPermission(link.dataset.requiresPermissions)) {
            closeWorkspace();
            frame.removeAttribute("src");
          }
        });
      };
      bindWorkspace(collectionLink, "collection-requests.html?embedded=1");
      bindWorkspace(associateLink, "admin.html?associatesOnly=1#window-associate-setup");
      sidebarNav.addEventListener("click", (event) => {
        const target = event.target.closest("a");
        if (target && target !== profileLink && target !== collectionLink && target !== associateLink) closeWorkspace();
      });
    }
  }

  // Reception and Admin already expose the catalogue in their own navigation.
  // Give other permitted roles an in-workspace launcher for the same catalogue.
  if (hasPermission('manage_users') && pageName !== 'admin.html') {
    const sidebarNav = document.querySelector('.sidebar-nav');
    if (sidebarNav && !sidebarNav.querySelector('[data-user-management-launcher]')) {
      const link = document.createElement('a');
      link.href = 'admin.html#window-employee-management';
      link.dataset.userManagementLauncher = 'true';
      link.textContent = 'User Management';
      sidebarNav.appendChild(link);
    }
  }
  if (hasPermission("manage_tests")
    && !["admin.html", "reception.html", "test-catalog.html"].includes(pageName)) {
    const sidebarNav = document.querySelector(".sidebar-nav");
    if (sidebarNav && !sidebarNav.querySelector('a[data-test-catalog-launcher]')) {
      const link = document.createElement("a");
      link.href = "#test-catalog";
      link.dataset.testCatalogLauncher = "true";
      link.textContent = "Test Catalogue";
      sidebarNav.appendChild(link);
    }
  }
  if (!window.location.pathname.endsWith("admin.html")
    && !window.location.pathname.endsWith("test-catalog.html")
    && !window.location.pathname.endsWith("reception.html")) {
    initializeTestCatalogueModal();
  }

  // Sidebar navigation: show/hide sections
  // Skip for reception.html as it has its own logic
  if (!window.location.pathname.includes("reception.html")) {
    const allSections = document.querySelectorAll("main .panel, main section[id]");
    const navLinks = document.querySelectorAll(".sidebar-nav a");

    const showSection = (targetId) => {
      allSections.forEach(section => {
        if (section.id) section.hidden = section.id !== targetId;
      });
      navLinks.forEach(link => {
        const href = link.getAttribute("href") || "";
        link.classList.toggle("active", href === `#${targetId}`);
      });
      syncSidebarNavigationGroups();
    };

    navLinks.forEach(link => {
      link.addEventListener("click", e => {
        const href = link.getAttribute("href") || "";
        if (href.startsWith("#")) {
          e.preventDefault();
          const targetId = href.slice(1);
          showSection(targetId);
          link.dispatchEvent(new CustomEvent("sectionActivated", { bubbles: true, detail: { sectionId: targetId } }));
        }
      });
    });

  const requestedHash = window.location.hash;
  const requestedLink = requestedHash && document.querySelector(`.sidebar-nav a[href="${requestedHash}"]`);
  const activeLink = requestedLink || document.querySelector(".sidebar-nav a.active");
  if (activeLink) {
    const href = activeLink.getAttribute("href") || "";
    if (href.startsWith("#")) showSection(href.slice(1));
    } else if (navLinks.length > 0) {
      const firstHref = navLinks[0].getAttribute("href") || "";
      if (firstHref.startsWith("#")) showSection(firstHref.slice(1));
    }
  }

  return user;
}

// Alias for compatibility
function initPage(role) { return protectPage(role ? [role] : []); }

function getRoleHome(role, user) {
  const permissions = Array.isArray(user?.permissions) ? user.permissions : [];
  const hasPermission = (permission) => permissions.includes(permission);
  switch (role) {
    case "superadmin":
    case "admin": return "admin.html";
    case "manager": return "admin.html";
    case "receptionist": return "reception.html";
    case "na":
      if (hasPermission("manage_patients")) return "reception.html#new-visit";
      if (hasPermission("edit_patient_entries")) return "reception.html#patient-management";
      if (hasPermission("manage_billing")) return "reception.html#billing";
      if (hasPermission("collect_due_payments")) return "reception.html#due-collection";
      if (hasPermission("enter_blood_results")) return "reception.html#results-entry";
      if (hasPermission("view_reports") || hasPermission("print_reports") || hasPermission("download_reports") || hasPermission("share_whatsapp_pdf")) return "reception.html#reports";
      if (hasPermission("manage_tests")) return "reception.html#test-catalog";
      if (hasPermission("manage_users")) return "admin.html#window-employee-management";
      if (hasPermission("assign_collection_cases")) return "collection-requests.html";
      if (user?.accessControls?.edit_patient_details) return "reception.html#patient-management";
      if (hasPermission("manage_associates")) return "admin.html#window-associate-setup";
      return "profile.html";
    case "blood_sample_technician":
      if (hasPermission("enter_blood_results")) return "reception.html#results-entry";
      if (hasPermission("view_reports") || hasPermission("print_reports") || hasPermission("download_reports") || hasPermission("share_whatsapp_pdf")) return "reception.html#reports";
      if (hasPermission("manage_patients")) return "reception.html#new-visit";
      if (hasPermission("edit_patient_entries")) return "reception.html#patient-management";
      if (hasPermission("manage_users")) return "admin.html#window-employee-management";
      if (hasPermission("assign_collection_cases")) return "collection-requests.html";
      if (hasPermission("manage_associates")) return "admin.html#window-associate-setup";
      return "reception.html#technician-overview";
    case "ct_technician": return "ct_technician.html";
    case "mri_technician": return "mri_technician.html";
    case "usg_technician": return "usg_technician.html";
    case "diagnostic_technician":
    case "xray_technician":
    case "ncv_technician":
    case "pft_technician":
    case "cardiology_technician":
    case "uroflowmetry_technician":
    case "eeg_technician":
    case "endoscopy_technician": return "diagnostic_technician.html";
    default: return "login.html";
  }
}

function currency(value) {
  return `Rs. ${Number(value || 0).toFixed(2)}`;
}

function formatDate(dateString) {
  if (!dateString) return "-";
  try {
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return dateString;
    const day = String(date.getDate()).padStart(2, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const year = String(date.getFullYear()).slice(-2);
    return `${day}/${month}/${year}`;
  } catch (_error) {
    return dateString;
  }
}

function isPathologyTest(testName = "", testCategory = "") {
  return ReportEligibility.isPathologyTest(testName, testCategory);
}

function showMessage(elementId, message, isError = false) {
  const element = document.getElementById(elementId);
  if (!element) return;
  element.textContent = message;
  element.className = `message ${isError ? "error" : "success"}`;
  setTimeout(() => {
    element.textContent = "";
    element.className = "message";
  }, 4000);
}

function debounce(fn, delay) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function createHiddenPrintFrame() {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0;visibility:hidden;";
  document.body.appendChild(frame);
  return frame;
}

function printHtmlInHiddenFrame(frame, html) {
  const printWindow = frame?.contentWindow;
  const printDocument = frame?.contentDocument || printWindow?.document;
  if (!printWindow || !printDocument) {
    frame?.remove();
    throw new Error("Unable to prepare the print document.");
  }

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    frame.remove();
  };

  printDocument.open();
  printDocument.write(html);
  printDocument.close();
  printWindow.addEventListener("afterprint", cleanup, { once: true });

  const imageLoads = Array.from(printDocument.images || []).map((image) => {
    if (image.complete) return Promise.resolve();
    return new Promise((resolve) => {
      image.addEventListener("load", resolve, { once: true });
      image.addEventListener("error", resolve, { once: true });
    });
  });
  const timeout = new Promise((resolve) => setTimeout(resolve, 1200));

  Promise.race([Promise.all(imageLoads), timeout])
    .then(() => {
      printWindow.focus();
      printWindow.print();
      // Browsers that do not emit afterprint still release the hidden frame.
      setTimeout(cleanup, 60000);
    })
    .catch(cleanup);
}

function renderReportBodyChoice(visitId, test, showName = false) {
  const selected = reportBodySelections.get(String(visitId));
  const checked = !selected || selected.includes(String(test.id));
  const name = escapeResultFieldHtml(test.name);
  return `<label class="report-body-choice">
    <input type="checkbox" data-report-body-visit="${Number(visitId)}" value="${Number(test.id)}" ${checked ? "checked" : ""}
      aria-label="Include ${name} in view and print">
    <span>${showName ? name : "View &amp; print"}</span>
  </label>`;
}

function renderReportBodyOptions(visit) {
  if (!visit || visit.status !== "reported" || !visit.reportBodies?.length) return "";
  if (!hasPermission("view_reports") && !hasPermission("print_reports")) return "";
  return `<fieldset class="report-body-options" data-report-options>
    <legend>Include in view and print</legend>
    ${visit.reportBodies.map(test => renderReportBodyChoice(visit.id, test, true)).join("")}
  </fieldset>`;
}

function renderReportEntryHeading(visitId, test) {
  const choice = hasPermission("view_reports") || hasPermission("print_reports")
    ? renderReportBodyChoice(visitId, test) : "";
  return `<div class="report-entry-heading"><strong>${escapeResultFieldHtml(test.name)}</strong>${choice}</div>
    <span>Status: ${escapeResultFieldHtml(test.status)}</span>`;
}

document.addEventListener("change", event => {
  const box = event.target;
  const visitId = box.dataset?.reportBodyVisit;
  if (!visitId) return;
  const group = box.closest("[data-report-options]") || box.closest("[data-result-form]").parentElement;
  const selector = `input[data-report-body-visit="${visitId}"]`;
  const choices = Array.from(group.querySelectorAll(selector));
  const selected = choices.filter(choice => choice.checked).map(choice => choice.value);
  if (selected.length === choices.length) reportBodySelections.delete(visitId);
  else reportBodySelections.set(visitId, selected);
  // Enter Results and Reports can both be mounted for this visit.
  document.querySelectorAll(selector).forEach(choice => {
    choice.checked = !reportBodySelections.has(visitId) || selected.includes(choice.value);
  });
});

function openPathologyReport(visitId, shouldPrint, messageId, beforeLoad, afterPreviewPrint) {
  if (!visitId || !hasPermission(shouldPrint ? "print_reports" : "view_reports")) return;
  openHtmlReport(visitId, shouldPrint, null, {
    beforeLoad,
    preparePreviewPrint: hasPermission("print_reports")
      ? () => API.request(`/api/visits/${visitId}/print`, { method: "POST" }) : null,
    afterPreviewPrint,
    onPrintReady: () => showMessage(messageId, "Report opened for printing"),
    onError: message => showMessage(messageId, message, true),
  });
}

function openHtmlReport(visitId, shouldPrint = false, includeLetterhead = null, options = {}) {
  const selected = reportBodySelections.get(String(visitId));
  const fail = options.onError || alert;
  if (selected?.length === 0) return fail("Select at least one report to view or print.");
  const selectionQuery = selected ? `&visitTestIds=${selected.join(",")}` : "";
  const token = localStorage.getItem("labToken");
  const printFrame = shouldPrint ? createHiddenPrintFrame() : null;
  const popup = shouldPrint ? null : window.open("", "_blank", "width=900,height=700");
  if (!shouldPrint && !popup) return alert("Please allow popups for this site.");

  if (popup) popup.document.write("<html><body><p>Loading report...</p></body></html>");
  const letterheadQuery = includeLetterhead === false ? "&letterhead=0" : includeLetterhead === true ? "&letterhead=1" : "";
  const printModeQuery = shouldPrint ? "&print=1" : "";
  Promise.resolve().then(() => options.beforeLoad?.()).then(() => fetch(`/api/visits/${visitId}/report?format=html${letterheadQuery}${printModeQuery}${selectionQuery}`, {
    headers: { Authorization: `Bearer ${token}` },
  }))
    .then(async response => {
      if (response.ok) return response.text();
      const error = await response.json().catch(() => ({}));
      throw new Error(error.message || "Unable to open report");
    })
    .then(async html => {
      if (printFrame) {
        // A rejected selection must not consume a user's print allowance.
        await API.request(`/api/visits/${visitId}/print`, { method: "POST" });
        printHtmlInHiddenFrame(printFrame, html);
        options.onPrintReady?.();
        return;
      }
      popup.document.open();
      popup.document.write(html);
      popup.document.close();
      if (typeof options.preparePreviewPrint === 'function') {
        let printing = false;
        const style = popup.document.createElement('style');
        style.textContent = '.lab-preview-print{position:fixed;right:20px;bottom:20px;z-index:99999;padding:11px 18px;border:0;border-radius:8px;background:#087f73;color:white;font:600 14px Arial,sans-serif;cursor:pointer;box-shadow:0 3px 14px #0003}@media print{.lab-preview-print{display:none!important}}';
        popup.document.head.appendChild(style);
        const button = popup.document.createElement('button');
        button.type = 'button'; button.className = 'lab-preview-print'; button.textContent = 'Print report';
        popup.document.body.appendChild(button);
        const print = async () => {
          if (printing) return;
          printing = true; button.disabled = true;
          try {
            await options.preparePreviewPrint();
            if (popup.closed) return;
            // Preview HTML is intentionally read-only for users who cannot
            // print. The permission-checked print action enables its print CSS.
            popup.document.body.classList.remove('report-read-only');
            popup.addEventListener('afterprint', () => {
              popup.close();
              window.focus();
              options.afterPreviewPrint?.();
            }, { once: true });
            popup.focus(); popup.print();
          } catch (error) {
            if (!popup.closed) popup.document.body.classList.add('report-read-only');
            popup.alert(error?.message || 'Unable to print the report.');
          } finally { printing = false; if (!popup.closed) button.disabled = false; }
        };
        button.addEventListener('click', print);
        // Capture on the window before the read-only document's Ctrl+P guard.
        popup.addEventListener('keydown', event => {
          const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'p';
          const enter = event.key === 'Enter' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.target?.closest?.('button, a, input, textarea, select, [contenteditable="true"]');
          if ((!shortcut && !enter) || event.repeat || event.isComposing) return;
          event.preventDefault(); event.stopPropagation(); print();
        }, true);
      }
      if (typeof options.onEnterPrint === 'function') {
        let printing = false;
        popup.document.addEventListener('keydown', async (event) => {
          if (event.key !== 'Enter' || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (event.target?.closest?.('button, a, input, textarea, select, [contenteditable="true"]')) return;
          event.preventDefault();
          if (printing) return;
          printing = true;
          try { await options.onEnterPrint(); } finally { printing = false; }
        }, true);
      }
    })
    .catch(error => { printFrame?.remove(); popup?.close(); fail(error?.message || "Unable to open report"); });
}

// Only partial selections live here, keyed by visit for the current workspace.
// They never change the saved report, patient portal or parameter checkboxes.
const reportBodySelections = new Map();

function findNextPendingResultVisit(list, currentVisitId) {
  const visits = Array.from(list?.querySelectorAll('[data-visit-id]') || []);
  const current = visits.findIndex(item => String(item.dataset.visitId) === String(currentVisitId));
  const ordered = current < 0 ? visits : visits.slice(current + 1).concat(visits.slice(0, current));
  return ordered.find(item => item.dataset.visitStatus !== 'reported') || null;
}

function openHtmlBill(visitId, shouldPrint = false, existingPopup = null) {
  const token = localStorage.getItem("labToken");
  const printFrame = shouldPrint && !existingPopup ? createHiddenPrintFrame() : null;
  const popup = existingPopup || (printFrame ? null : window.open("", "_blank", "width=900,height=700"));
  if (!popup && !printFrame) return alert("Please allow popups for this site.");

  if (popup && !existingPopup) {
    popup.document.write("<html><body><p>Loading bill...</p></body></html>");
  }

  fetch(`/api/visits/${visitId}/bill?format=html`, {
    headers: { Authorization: `Bearer ${token}` },
  })
    .then(r => r.ok ? r.text() : Promise.reject("Failed"))
    .then(html => {
      if (printFrame) {
        printHtmlInHiddenFrame(printFrame, html);
        return;
      }
      popup.document.open();
      popup.document.write(html);
      popup.document.close();
      if (shouldPrint) setTimeout(() => popup.print(), 250);
    })
    .catch(() => {
      printFrame?.remove();
      if (!existingPopup) popup?.close();
      alert("Unable to open bill");
    });
}

async function shareBillViaWhatsApp(visitId) {
  const whatsappWindow = window.open("about:blank", "_blank");
  try {
    const bill = await API.request(`/api/visits/${visitId}/bill-share`);
    const rawPhone = String(bill.patientPhone || "").replace(/\D/g, "");
    if (!rawPhone) {
      throw new Error("Add the patient's phone number before sharing the bill.");
    }

    const whatsappPhone = rawPhone.length === 10
      ? `91${rawPhone}`
      : rawPhone.length === 11 && rawPhone.startsWith("0")
        ? `91${rawPhone.slice(1)}`
        : rawPhone;
    const message = [
      `Dear ${bill.patientName || "Patient"},`,
      `Your bill receipt for ${bill.billNo || "your visit"} is ready.`,
      `You can view or download your bill securely here: ${bill.billUrl}`,
      "Thank you.",
    ].join("\n");

    const whatsappUrl = `https://wa.me/${whatsappPhone}?text=${encodeURIComponent(message)}`;
    if (whatsappWindow) {
      whatsappWindow.location.replace(whatsappUrl);
    } else {
      window.location.href = whatsappUrl;
    }
  } catch (error) {
    whatsappWindow?.close();
    alert(error.message || "Unable to prepare the bill for WhatsApp.");
  }
}

async function shareBillPdfViaWhatsApp(visitId, billNo = "") {
  let whatsappWindow = null;
  try {
    const bill = await API.request(`/api/visits/${visitId}/bill-share`);
    const rawPhone = String(bill.patientPhone || "").replace(/\D/g, "");
    if (!rawPhone) {
      throw new Error("Add the patient's phone number before sharing the bill PDF.");
    }

    const whatsappPhone = rawPhone.length === 10
      ? `91${rawPhone}`
      : rawPhone.length === 11 && rawPhone.startsWith("0")
        ? `91${rawPhone.slice(1)}`
        : rawPhone;
    if (whatsappPhone.length < 7 || whatsappPhone.length > 15) {
      throw new Error("Enter a valid patient WhatsApp number.");
    }

    const saved = await downloadBillPdf(visitId, billNo || bill.billNo || "");
    if (saved?.canceled) {
      return;
    }

    const message = [
      `Dear ${bill.patientName || "Patient"},`,
      `Your bill receipt for ${bill.billNo || "your visit"} is ready.`,
      `You can view or download your bill securely here: ${bill.billUrl}`,
      "Thank you.",
    ].join("\n");
    const whatsappUrl = `https://wa.me/${whatsappPhone}?text=${encodeURIComponent(message)}`;
    // Show the native/browser PDF save action first. Opening WhatsApp before
    // it can steal focus from Electron's Windows save dialog.
    whatsappWindow = window.open(whatsappUrl, "_blank");
    if (whatsappWindow) {
      whatsappWindow.opener = null;
      whatsappWindow.focus?.();
    } else {
      alert("The bill PDF was saved. Please allow popups to open the patient's WhatsApp chat.");
    }
  } catch (error) {
    whatsappWindow?.close();
    alert(error.message || "Unable to prepare the bill PDF for WhatsApp.");
  }
}

let browserPdfLibraryPromise = null;
function ensureBrowserPdfLibrary() {
  if (typeof html2pdf === 'function') return Promise.resolve();
  if (browserPdfLibraryPromise) return browserPdfLibraryPromise;
  browserPdfLibraryPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js';
    script.async = true;
    const timer = setTimeout(() => { script.remove(); reject(new Error('The PDF generator could not be loaded. Check your connection and try again.')); }, 15000);
    script.onload = () => { clearTimeout(timer); resolve(); };
    script.onerror = () => { clearTimeout(timer); script.remove(); reject(new Error('The PDF generator could not be loaded. Check your connection and try again.')); };
    document.head.appendChild(script);
  }).catch(error => { browserPdfLibraryPromise = null; throw error; });
  return browserPdfLibraryPromise;
}

async function downloadBillPdf(visitId, billNo = "") {
  const billHtml = await API.request(`/api/visits/${visitId}/bill?format=html`);
  const cleanBillNo = String(billNo || `visit-${visitId}`).replace(/[^a-z0-9_-]/gi, "_");
  const pdfFileName = `Bill_${cleanBillNo}.pdf`;

  if (window.labLmsDesktop?.saveBillPdf) {
    return window.labLmsDesktop.saveBillPdf(billHtml, pdfFileName);
  }
  await ensureBrowserPdfLibrary();

  const finishBrowserPdfExport = beginBrowserPdfExport();
  const iframe = document.createElement("iframe");
  iframe.style.cssText = "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0;visibility:hidden;";
  document.body.appendChild(iframe);

  try {
    const documentFrame = iframe.contentDocument || iframe.contentWindow?.document;
    if (!documentFrame) throw new Error("Unable to prepare the bill PDF.");
    documentFrame.open();
    documentFrame.write(billHtml);
    documentFrame.close();

    await Promise.race([
      Promise.all([
        documentFrame.fonts?.ready || Promise.resolve(),
        ...Array.from(documentFrame.images || []).map((image) => image.complete
          ? Promise.resolve()
          : new Promise((resolve) => {
              image.addEventListener("load", resolve, { once: true });
              image.addEventListener("error", resolve, { once: true });
            })),
      ]),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    // SVG data URLs can be omitted or softened by some browser PDF engines.
    // Rasterize them at print resolution first, keeping the bill QR crisp.
    for (const image of Array.from(documentFrame.images || [])) {
      if (!image.src.startsWith("data:image/svg+xml")) continue;
      await image.decode().catch(() => {});
      const bounds = image.getBoundingClientRect();
      if (!bounds.width || !bounds.height) continue;
      const canvas = documentFrame.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(bounds.width * 6));
      canvas.height = Math.max(1, Math.ceil(bounds.height * 6));
      const context = canvas.getContext("2d");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      image.src = canvas.toDataURL("image/png");
      await image.decode().catch(() => {});
    }
    const billContent = documentFrame.body;
    if (!billContent?.querySelector(".bill-slip, .receipt")) throw new Error("The bill layout could not be prepared.");

    // html2pdf clones only the supplied body. Carry its original print styles
    // into that clone, then remove screen-only margins and shadows.
    Array.from(documentFrame.head.querySelectorAll("style")).forEach((style) => {
      billContent.insertBefore(style.cloneNode(true), billContent.firstChild);
    });
    const pdfLayoutStyle = documentFrame.createElement("style");
    pdfLayoutStyle.textContent = "html, body { margin: 0 !important; width: 210mm !important; background: #fff !important; } .bill-slip { margin: 0 !important; box-shadow: none !important; }";
    billContent.insertBefore(pdfLayoutStyle, billContent.querySelector(".bill-slip, .receipt"));

    await html2pdf()
      .set({
        margin: 0,
        filename: pdfFileName,
        image: { type: "jpeg", quality: 0.98 },
        html2canvas: { scale: 2, useCORS: true, logging: false, scrollY: 0, scrollX: 0 },
        jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
        pagebreak: { mode: ["css", "legacy"] },
      })
      .from(billContent)
      .save();
  } finally {
    iframe.remove();
    finishBrowserPdfExport();
  }
}

async function saveBrowserReportPdf(iframeDoc, options) {
  await ensureBrowserPdfLibrary();
  if (iframeDoc.defaultView.__labReportPaginationPromise) {
    await iframeDoc.defaultView.__labReportPaginationPromise;
  }
  const pages = Array.from(iframeDoc.querySelectorAll(".report-generated-page"));
  if (!pages.length) throw new Error("Report pages are not ready for PDF download. Please try again.");
  const reportStyles = Array.from(iframeDoc.head.querySelectorAll("style")).map(style => style.textContent).join("\n");

  // Rasterize embedded SVG artwork at print resolution in its own document.
  // This preserves QR codes, barcodes and pads through html2canvas's clone.
  for (const image of iframeDoc.querySelectorAll(".report-generated-page img")) {
    if (!image.src.startsWith("data:image/svg+xml")) continue;
    await image.decode();
    const bounds = image.getBoundingClientRect();
    const canvas = iframeDoc.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(bounds.width * 4));
    canvas.height = Math.max(1, Math.ceil(bounds.height * 4));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    image.src = canvas.toDataURL("image/png");
    await image.decode();
  }

  let pdf;
  for (const page of pages) {
    const content = page.querySelector(".report-generated-content");
    if (!content?.textContent.trim() || !content.getBoundingClientRect().height) {
      throw new Error("Report content could not be rendered. Please try again.");
    }
    // Capture one measured sheet, not the entire report: oversized canvases
    // silently turn blank in browsers when many reports/pages are combined.
    const worker = html2pdf().from(page).set({
      ...options,
      pagebreak: { mode: [] },
      html2canvas: {
        ...options.html2canvas,
        x: 0,
        y: 0,
        width: page.getBoundingClientRect().width,
        height: page.getBoundingClientRect().height,
        backgroundColor: null,
        onclone: (clonedDoc) => {
          // Keep workspace styles from changing report tables or image sizes.
          clonedDoc.querySelectorAll('style, link[rel="stylesheet"]').forEach(node => node.remove());
          const style = clonedDoc.createElement("style");
          // The library clones the sheet into the main document, not the
          // report iframe. Restore its styles and a stable A4 capture origin.
          style.textContent = reportStyles + `
            html, body { margin:0 !important; padding:0 !important; background:transparent !important; }
            .html2pdf__overlay, .html2pdf__container {
              left:0 !important; top:0 !important; right:auto !important;
              margin:0 !important; width:210mm !important; background:transparent !important;
            }
            .report-generated-page { margin:0 !important; background:transparent !important; }
          `;
          clonedDoc.head.appendChild(style);
          clonedDoc.querySelector(".report-generated-page > .letterhead-background")?.remove();
        },
      },
    }).toCanvas();
    const canvas = await worker.get("canvas");
    if (!canvas.width || !canvas.height) throw new Error("Report content could not be rendered. Please try again.");
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let hasContent = false;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 3] && Math.min(pixels[index], pixels[index + 1], pixels[index + 2]) < 240) {
        hasContent = true;
        break;
      }
    }
    if (!hasContent) throw new Error("Report content could not be rendered. Please try again.");
    // Composite the pad at the exact page origin. html2canvas can misplace
    // full-page images when cloning a later sheet from an off-screen iframe.
    const context = canvas.getContext("2d");
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalCompositeOperation = "destination-over";
    const pad = page.querySelector(":scope > .letterhead-background");
    if (pad) context.drawImage(pad, 0, 0, canvas.width, canvas.height);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.restore();
    if (!pdf) {
      await worker.toPdf();
      pdf = await worker.get("pdf");
      // Canvas height rounding can add a second page containing only the
      // bottom edge of this already-paginated A4 sheet.
      while (pdf.getNumberOfPages() > 1) pdf.deletePage(pdf.getNumberOfPages());
    } else {
      pdf.addPage();
      pdf.addImage(canvas.toDataURL("image/jpeg", 1), "JPEG", 0, 0, 210, 297);
    }
  }
  pdf.save(options.filename);
}

async function shareAndDownloadReport(visitId, includeLetterhead = null, shareViaWhatsApp = true, patientPhoneInput = "", visitTestIds = "") {
  try {
    const user = getUser();
    if (!user) throw new Error("Please log in first");
    if (shareViaWhatsApp && !hasPermission("share_whatsapp_pdf")) {
      throw new Error("You need WhatsApp Report PDF permission to share a report.");
    }
    if (!shareViaWhatsApp && !hasPermission("download_reports")) {
      throw new Error("You need Download Report PDF permission to download a report.");
    }

    const data = await API.request(`/api/visits/${visitId}`);
    const visit = data.visit;
    const tests = data.tests || [];
    const patientPhone = visit.phone;
    const billNo = visit.bill_no;
    const patientName = visit.patient_name;

    if (shareViaWhatsApp && (Number(visit.amount_due) > 0.005 || visit.payment_status !== "paid")) {
      throw new Error("Clear the outstanding bill in Due Collection before sharing this report on WhatsApp.");
    }

    const hasPathology = tests.some(t => isPathologyTest(t.name, t.category));
    if (!hasPathology) return alert("WhatsApp Sharing is only for Pathology/Blood reports.");

    let whatsappShare = null;
    if (shareViaWhatsApp) {
      let patientPhone = String(patientPhoneInput || visit.phone || "").trim();
      if (!patientPhone) {
        patientPhone = window.prompt("Enter the patient's WhatsApp phone number. It will be saved to this patient record.", "") || "";
      }
      patientPhone = patientPhone.trim();
      if (!patientPhone) return;

      const contact = await API.request(`/api/visits/${visitId}/report-contact`, {
        method: "PATCH",
        body: JSON.stringify({ phone: patientPhone }),
      });
      const phoneDigits = String(contact.patientPhone || patientPhone).replace(/\D/g, "");
      const whatsappPhone = phoneDigits.length === 10
        ? `91${phoneDigits}`
        : phoneDigits.length === 11 && phoneDigits.startsWith("0")
          ? `91${phoneDigits.slice(1)}`
          : phoneDigits;
      if (whatsappPhone.length < 7 || whatsappPhone.length > 15) {
        throw new Error("Enter a valid patient WhatsApp number.");
      }

      whatsappShare = {
        phone: whatsappPhone,
        message: [
          `Dear ${contact.patientName || patientName || "Patient"},`,
          `Your lab report for Bill ${contact.billNo || billNo || ""} is ready.`,
          `Open your secure report here: ${contact.reportUrl}`,
        ].join("\n"),
      };
    }

    const letterheadQuery = includeLetterhead === false ? "&letterhead=0" : includeLetterhead === true ? "&letterhead=1" : "";
    const whatsappQuery = shareViaWhatsApp ? "&whatsapp=1" : "";
    const selectionQuery = visitTestIds ? `&visitTestIds=${encodeURIComponent(visitTestIds)}` : "";
    const reportHtml = await API.request(`/api/visits/${visitId}/report?format=html&pdf=1${whatsappQuery}${letterheadQuery}&actions=0${selectionQuery}`);
    const pdfFileName = `Report_${billNo}_${patientName.replace(/\s+/g, '_')}.pdf`;

    if (window.labLmsDesktop?.saveReportPdf) {
      const saved = await window.labLmsDesktop.saveReportPdf(reportHtml, pdfFileName);
      if (saved?.canceled) return;
      if (whatsappShare) {
        await API.request(`/api/visits/${visitId}/report-share-status`);
        window.open(`https://wa.me/${whatsappShare.phone}?text=${encodeURIComponent(whatsappShare.message)}`, "_blank", "noopener");
      }
      return;
    }

    const opt = {
      margin: 0,
      filename: pdfFileName,
      image: { type: 'jpeg', quality: 1.0 },
      html2canvas: {
        scale: 2,
        useCORS: true,
        logging: false,
        allowTaint: false,
        scrollY: 0,
        scrollX: 0,
        windowWidth: 794,
      },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      pagebreak: { mode: ['css', 'legacy'] },
    };

    const finishBrowserPdfExport = beginBrowserPdfExport();
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:none;';
    document.body.appendChild(iframe);

    try {
      const iframeDoc = iframe.contentDocument || iframe.contentWindow.document;
      iframeDoc.open();
      const pdfLayoutOverrides = `
        <style>
          html { padding: 0 !important; background: #fff !important; }
          body { margin: 0 !important; width: 210mm !important; background: #fff !important; box-shadow: none !important; }
          body.multi-report { width: 210mm !important; min-height: 0 !important; padding: 0 !important; }
          .multi-report-page { width: 210mm !important; min-height: 297mm !important; margin: 0 !important; box-shadow: none !important; }
          .report-view-controls, .view-only-print-notice { display: none !important; }
        </style>`;
      iframeDoc.write(reportHtml.replace(/<\/head>/i, `${pdfLayoutOverrides}</head>`));
      iframeDoc.close();

      await Promise.race([
        Promise.all(Array.from(iframeDoc.images).map((image) => image.complete
          ? Promise.resolve()
          : new Promise((resolve) => {
              image.addEventListener("load", resolve, { once: true });
              image.addEventListener("error", resolve, { once: true });
            }))),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);

      await saveBrowserReportPdf(iframeDoc, opt);
    } finally {
      iframe.remove();
      finishBrowserPdfExport();
    }

    if (whatsappShare) {
      await API.request(`/api/visits/${visitId}/report-share-status`);
      window.open(`https://wa.me/${whatsappShare.phone}?text=${encodeURIComponent(whatsappShare.message)}`, "_blank", "noopener");
    }

  } catch (error) {
    console.error("Report sharing error:", error);
    alert(error.message || "Unable to generate or share report");
  }
}

function downloadReportPdf(visitId, includeLetterhead = null, visitTestIds = "") {
  return shareAndDownloadReport(visitId, includeLetterhead, false, "", visitTestIds);
}

window.addEventListener("message", (event) => {
  if (event.origin !== window.location.origin) return;

  const action = event.data?.action;
  const visitId = Number(event.data?.visitId);
  const patientPhone = String(event.data?.patientPhone || "").trim();
  if (event.data?.type !== "lab-lms-report-action" || !Number.isInteger(visitId) || visitId <= 0) return;

  if (action === "whatsapp") {
    shareAndDownloadReport(visitId, null, true, patientPhone);
    return;
  }

  if (action === "download") {
    downloadReportPdf(visitId, null, event.data.visitTestIds).catch((error) => {
      alert(error.message || "Unable to download the report PDF.");
    });
  }
});

function normalizeCalculationParameterName(value = "") {
  return String(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function escapeResultFieldHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const ADDITIONAL_RICH_PREFIX = 'LABSHIELD-RICH-1:';
function parseAdditionalRichText(value) {
  const text = String(value || '');
  if (text.startsWith(ADDITIONAL_RICH_PREFIX)) {
    try {
      const parts = JSON.parse(text.slice(ADDITIONAL_RICH_PREFIX.length));
      if (Array.isArray(parts) && parts.every(part => Array.isArray(part) && typeof part[0] === 'string' && typeof part[1] === 'boolean')) return parts;
    } catch (_) { /* Preserve malformed and legacy text as plain text. */ }
  }
  return [[text, false]];
}
function renderAdditionalRichText(value) {
  return parseAdditionalRichText(value).map(([text, bold]) => bold ? `<strong>${escapeResultFieldHtml(text)}</strong>` : escapeResultFieldHtml(text)).join('').replace(/\n/g, '<br>');
}
function serializeAdditionalRichText(editor) {
  const parts = [];
  const add = (text, bold) => { if (!text) return; const last = parts[parts.length - 1]; if (last && last[1] === bold) last[0] += text; else parts.push([text, bold]); };
  const visit = (node, bold = false) => {
    if (node.nodeType === Node.TEXT_NODE) { add(node.nodeValue, bold); return; }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.tagName === 'BR') { add('\n', bold); return; }
    const block = node !== editor && ['DIV', 'P'].includes(node.tagName);
    if (block && parts.length && !parts[parts.length - 1][0].endsWith('\n')) add('\n', bold);
    const strong = bold || ['B', 'STRONG'].includes(node.tagName) || /^(bold|[6-9]00)$/.test(node.style.fontWeight);
    node.childNodes.forEach(child => visit(child, strong));
  };
  visit(editor);
  return parts.some(part => part[1]) ? ADDITIONAL_RICH_PREFIX + JSON.stringify(parts) : parts.map(part => part[0]).join('');
}

function normalizeAdditionalResultRows(value) {
  let rows = value;
  if (typeof rows === "string") {
    try {
      rows = JSON.parse(rows);
    } catch {
      rows = [];
    }
  }
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => ({
    investigation: String(row?.investigation ?? ""),
    result: String(row?.result ?? ""),
    referenceValue: String(row?.referenceValue ?? ""),
    unit: String(row?.unit ?? ""),
  })).filter((row) => Object.values(row).some((value) => value.trim()));
}

function renderAdditionalResultRow(row = {}, disabled = false) {
  const value = (name) => escapeResultFieldHtml(row[name] || "");
  return `<tr data-additional-test-row>
    <td><input type="text" data-additional-investigation value="${value("investigation")}" maxlength="2000" aria-label="Investigation" ${disabled ? "disabled" : ""}></td>
    <td><input type="text" data-additional-result value="${value("result")}" maxlength="2000" aria-label="Result" ${disabled ? "disabled" : ""}></td>
    <td><input type="text" data-additional-reference-value value="${value("referenceValue")}" maxlength="2000" aria-label="Reference Value" ${disabled ? "disabled" : ""}></td>
    <td><input type="text" data-additional-unit value="${value("unit")}" maxlength="2000" aria-label="Unit" ${disabled ? "disabled" : ""}></td>
    <td class="additional-test-row-actions"><button type="button" class="danger-btn compact-btn" data-remove-additional-test-row aria-label="Remove additional test row" ${disabled ? "disabled" : ""}>Remove</button></td>
  </tr>`;
}

function renderReportAdditionBlock(block, disabled = false) {
  const lock = disabled ? 'disabled' : '';
  if (Array.isArray(block.rows)) {
    return `<div data-additional-block="test">
      <div class="additional-test-table-wrap" data-additional-test-table>
        <table class="additional-test-entry-table">
          <thead><tr><th>Investigation</th><th>Result</th><th>Reference Value</th><th>Unit</th><th aria-label="Row actions"></th></tr></thead>
          <tbody data-additional-test-rows>${block.rows.map(row => renderAdditionalResultRow(row, disabled)).join('')}</tbody>
        </table>
      </div>
      <button type="button" class="secondary-btn" data-additional-test-row-add ${lock}>Add row</button>
      <div class="report-addition-suggestion-menu" data-additional-row-suggestions hidden aria-label="Previously used test additions"></div>
    </div>`;
  }
  return `<div data-additional-block="text">
    <div class="additional-text-heading">
      <span>Additional report text (optional)</span>
      <button type="button" class="danger-btn compact-btn" data-remove-additional-text aria-label="Remove text box" ${lock}>Remove</button>
    </div>
    <textarea hidden data-additional-report-text ${lock}>${escapeResultFieldHtml(block.text)}</textarea>
    <div class="additional-rich-editor" data-additional-rich-editor contenteditable="${!disabled}" role="textbox" aria-multiline="true" aria-label="Additional report text" data-placeholder="Enter advice, instructions, or additional text for this report.">${renderAdditionalRichText(block.text)}</div>
    <small class="helper">Select text and press Ctrl+B to toggle bold.</small>
    <div class="report-addition-suggestion-menu" data-additional-text-suggestions hidden aria-label="Previously used report text"></div>
  </div>`;
}

function renderResultAdditionalText(test, disabled = false, position = "end") {
  const text = String(test.additional_report_text || "");
  const rows = normalizeAdditionalResultRows(test.additional_report_rows_json);
  let blocks = test.additional_report_blocks_json;
  if (typeof blocks === 'string') {
    try { blocks = JSON.parse(blocks); } catch { blocks = null; }
  }
  // Old reports printed the manual rows first, followed by a single note.
  if (!Array.isArray(blocks) || !blocks.length) {
    blocks = [];
    if (rows.length) blocks.push({ rows });
    if (text.trim()) blocks.push({ text });
  }
  const menuId = `additional-report-options-${test.id}-${position}`;
  const lock = disabled ? 'disabled' : '';
  return `<div class="result-additional-text" data-addition-position="${position}">
    <div data-additional-blocks>${blocks.map(block => renderReportAdditionBlock(block, disabled)).join('')}</div>
    <button type="button" class="secondary-btn result-additional-text-toggle" data-additional-text-toggle aria-label="${position === 'differential' ? 'Add content below Differential Count' : 'Add optional report content'}" aria-controls="${menuId}" aria-expanded="false" ${lock}>+</button>
    <div class="additional-report-mode-options" id="${menuId}" data-additional-text-holder role="group" aria-label="Optional report content type" hidden>
      <button type="button" class="secondary-btn" data-additional-mode="text" ${lock}>Text box</button>
      <button type="button" class="secondary-btn" data-additional-mode="test" ${lock}>Test addition</button>
    </div>
  </div>`;
}

function getAdditionalReportRowsFromForm(form) {
  return normalizeAdditionalResultRows(Array.from(form.querySelectorAll("[data-additional-test-row]")).map((row) => ({
    investigation: row.querySelector("[data-additional-investigation]")?.value || "",
    result: row.querySelector("[data-additional-result]")?.value || "",
    referenceValue: row.querySelector("[data-additional-reference-value]")?.value || "",
    unit: row.querySelector("[data-additional-unit]")?.value || "",
  })));
}

function readReportAdditions(panel) {
  const blocks = [];
  for (const block of panel?.querySelectorAll('[data-additional-block]') || []) {
    if (block.dataset.additionalBlock === 'text') {
      const text = block.querySelector('[data-additional-report-text]').value;
      if (text.trim()) blocks.push({text});
    } else {
      const rows = getAdditionalReportRowsFromForm(block);
      if (rows.length) blocks.push({rows});
    }
  }
  // Keep the original payload for an ordinary table and/or trailing note.
  if (blocks.length > 1 && !(blocks.length === 2 && blocks[0].rows && blocks[1].text)) {
    return {blocks};
  }
  return { text: blocks.find(b => b.text)?.text || '', rows: blocks[0]?.rows || [] };
}

function reportAdditionPayload(form) {
  const end = readReportAdditions(form.querySelector('[data-addition-position="end"]'));
  const differential = form.querySelector('[data-addition-position="differential"]');
  return {
    ...(end.blocks ? { additionalReportBlocks: end.blocks } : { additionalReportText: end.text, additionalReportRows: end.rows }),
    ...(differential ? { differentialAddition: readReportAdditions(differential) } : {}),
  };
}

function reportAdditionsChanged(form) {
  return Array.from(form.querySelectorAll('[data-addition-position]')).some(panel =>
    !panel.querySelector('[data-additional-text-toggle]').disabled &&
    JSON.stringify(readReportAdditions(panel)) !== panel.dataset.savedAdditions);
}

function markAdditionalReportDataSaved(form) {
  form.querySelectorAll('[data-addition-position]').forEach(panel => {
    panel.dataset.savedAdditions = JSON.stringify(readReportAdditions(panel));
  });
}

function attachResultAdditionalText(form) {
  const testId = Number(form.dataset.testId);
  // Most reports use no extra fields. Fetch suggestions only on demand,
  // sharing one request across the text and test rows for this form.
  let suggestions;
  const loadSuggestions = Number.isInteger(testId) && testId > 0 && typeof API?.request === "function"
    ? () => suggestions ??= API.request(`/api/visits/test-addition-suggestions/${testId}`).catch(() => null)
    : null;
  form.querySelectorAll('[data-addition-position]').forEach(panel => attachAdditionPanel(panel, loadSuggestions));
  markAdditionalReportDataSaved(form);
}

function attachAdditionPanel(panel, loadSuggestions) {
  const button = panel.querySelector('[data-additional-text-toggle]');
  const menu = panel.querySelector('[data-additional-text-holder]');
  const list = panel.querySelector('[data-additional-blocks]');
  const setExpanded = expanded => {
    menu.hidden = !expanded;
    button.setAttribute('aria-expanded', String(expanded));
  };
  button.addEventListener('click', () => {
    if (menu.hidden) loadSuggestions?.();
    setExpanded(menu.hidden);
  });
  list.querySelectorAll('[data-additional-block]').forEach(block => attachAdditionBlock(block, loadSuggestions));
  menu.addEventListener('click', event => {
    const choice = event.target.closest('[data-additional-mode]');
    if (!choice || choice.disabled || button.disabled) return;
    const block = choice.dataset.additionalMode === 'text' ? {text: ''} : {rows: [{}]};
    list.insertAdjacentHTML('beforeend', renderReportAdditionBlock(block));
    const holder = list.lastElementChild;
    attachAdditionBlock(holder, loadSuggestions, true);
    setExpanded(false);
    holder.querySelector('[data-additional-rich-editor], [data-additional-investigation]').focus();
  });
}

function attachAdditionBlock(holder, loadSuggestions, justAdded = false) {
  holder.querySelector('[data-remove-additional-text]')?.addEventListener('click', () => holder.remove());
  const suggestionState = { text: [], rows: [], activeRow: null };
  const textInput = holder.querySelector("[data-additional-report-text]");
  const textEditor = holder.querySelector('[data-additional-rich-editor]');
  const syncTextEditor = () => { if (textInput && textEditor) textInput.value = serializeAdditionalRichText(textEditor); };
  textEditor?.addEventListener('input', () => { syncTextEditor(); showTextSuggestions(textEditor.innerText); });
  textEditor?.addEventListener('focus', () => showTextSuggestions(textEditor.innerText));
  textEditor?.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      document.execCommand('bold', false);
      syncTextEditor();
    }
  });
  textEditor?.addEventListener('paste', event => {
    event.preventDefault();
    document.execCommand('insertText', false, event.clipboardData?.getData('text/plain') || '');
    syncTextEditor();
  });
  const textSuggestionMenu = holder.querySelector("[data-additional-text-suggestions]");
  const rowSuggestionMenu = holder.querySelector("[data-additional-row-suggestions]");

  const addAdditionalTestRow = (focus = false) => {
    const rows = holder.querySelector("[data-additional-test-rows]");
    if (!rows) return null;
    rows.insertAdjacentHTML("beforeend", renderAdditionalResultRow());
    const row = rows.lastElementChild;
    if (focus) row?.querySelector("[data-additional-investigation]")?.focus();
    return row;
  };
  const hideSuggestionMenu = (menu) => {
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = "";
    }
  };
  const showTextSuggestions = (filter = "") => {
    if (!textSuggestionMenu) return;
    const query = String(filter).trim().toLocaleLowerCase();
    const matches = suggestionState.text.filter((suggestion) => !query || parseAdditionalRichText(suggestion).map(part => part[0]).join('').toLocaleLowerCase().includes(query)).slice(0, 8);
    if (!matches.length) return hideSuggestionMenu(textSuggestionMenu);
    textSuggestionMenu.innerHTML = `<div class="report-addition-suggestion-heading">Previously used text</div>${matches.map((suggestion) => `<button type="button" class="report-addition-suggestion" data-additional-template="text" data-template-index="${suggestionState.text.indexOf(suggestion)}">${renderAdditionalRichText(suggestion)}</button>`).join("")}`;
    textSuggestionMenu.hidden = false;
  };
  const showRowSuggestions = (filter = "", row = null) => {
    if (!rowSuggestionMenu) return;
    if (row) suggestionState.activeRow = row;
    const query = String(filter).trim().toLocaleLowerCase();
    const matches = suggestionState.rows.filter((suggestion) => {
      const searchable = `${suggestion.investigation} ${suggestion.result} ${suggestion.referenceValue} ${suggestion.unit}`.toLocaleLowerCase();
      return !query || searchable.includes(query);
    }).slice(0, 8);
    if (!matches.length) return hideSuggestionMenu(rowSuggestionMenu);
    rowSuggestionMenu.innerHTML = `<div class="report-addition-suggestion-heading">Previously used test additions</div>${matches.map((suggestion) => {
      const index = suggestionState.rows.indexOf(suggestion);
      const detail = [suggestion.result, suggestion.referenceValue, suggestion.unit].filter(Boolean).join(" · ");
      return `<button type="button" class="report-addition-suggestion" data-additional-template="row" data-template-index="${index}"><strong>${escapeResultFieldHtml(suggestion.investigation || "Untitled investigation")}</strong>${detail ? `<span>${escapeResultFieldHtml(detail)}</span>` : ""}</button>`;
    }).join("")}`;
    rowSuggestionMenu.hidden = false;
  };
  const applyRowSuggestion = (row) => {
    const target = suggestionState.activeRow?.isConnected ? suggestionState.activeRow : addAdditionalTestRow(false);
    if (!target) return;
    target.querySelector("[data-additional-investigation]").value = row.investigation || "";
    target.querySelector("[data-additional-result]").value = row.result || "";
    target.querySelector("[data-additional-reference-value]").value = row.referenceValue || "";
    target.querySelector("[data-additional-unit]").value = row.unit || "";
    target.querySelector("[data-additional-investigation]")?.focus();
  };
  holder.addEventListener('focusout', event => {
    if (!holder.contains(event.relatedTarget)) {
      hideSuggestionMenu(textSuggestionMenu);
      hideSuggestionMenu(rowSuggestionMenu);
    }
  });
  holder.querySelector("[data-additional-test-row-add]")?.addEventListener("click", () => {
    addAdditionalTestRow(true);
  });
  textInput?.addEventListener("focus", () => showTextSuggestions(textInput.value));
  textInput?.addEventListener("input", () => showTextSuggestions(textInput.value));
  holder.addEventListener("focusin", (event) => {
    const input = event.target.closest("[data-additional-investigation]");
    if (input) showRowSuggestions(input.value, input.closest("[data-additional-test-row]"));
  });
  holder.addEventListener("input", (event) => {
    const input = event.target.closest("[data-additional-investigation]");
    if (input) showRowSuggestions(input.value, input.closest("[data-additional-test-row]"));
  });
  holder.addEventListener("click", (event) => {
    const template = event.target.closest("[data-additional-template]");
    if (template) {
      event.preventDefault();
      const index = Number(template.dataset.templateIndex);
      if (template.dataset.additionalTemplate === "text" && suggestionState.text[index] !== undefined && textInput) {
        textInput.value = suggestionState.text[index];
        if (textEditor) { textEditor.innerHTML = renderAdditionalRichText(textInput.value); textEditor.focus(); }
        hideSuggestionMenu(textSuggestionMenu);
      }
      if (template.dataset.additionalTemplate === "row" && suggestionState.rows[index]) {
        applyRowSuggestion(suggestionState.rows[index]);
        hideSuggestionMenu(rowSuggestionMenu);
      }
      return;
    }
    const removeButton = event.target.closest("[data-remove-additional-test-row]");
    if (!removeButton) return;
    event.preventDefault();
    event.stopPropagation();
    const row = removeButton.closest("[data-additional-test-row]");
    row?.remove();
    if (!holder.querySelector('[data-additional-test-row]')) holder.remove();
  });

  if (!loadSuggestions) return;
  const populateSuggestions = () => {
    loadSuggestions().then((data) => {
      suggestionState.text = Array.isArray(data?.textSuggestions) ? data.textSuggestions.filter((value) => typeof value === "string" && value.trim()) : [];
      suggestionState.rows = normalizeAdditionalResultRows(data?.rowSuggestions || []);
      if (textEditor && document.activeElement === textEditor) showTextSuggestions(textEditor.innerText);
      const active = document.activeElement;
      if (holder.contains(active) && active.matches('[data-additional-investigation]')) {
        showRowSuggestions(active.value, active.closest('[data-additional-test-row]'));
      }
    }).catch(() => {
      // Suggestions are a convenience only; report entry must remain usable if
      // an older server has not yet received this update.
    });
  };
  if (justAdded) populateSuggestions();
  else holder.addEventListener('focusin', populateSuggestions, { once: true });
}

async function savePendingResultAdditionalText(container, saveForm, visitId = null, includeResults = false) {
  for (const form of container.querySelectorAll("[data-result-form]")) {
    if (visitId != null && String(form.dataset.visitId) !== String(visitId)) continue;
    if (includeResults) validateWidalEntry(form);
    const inclusionChanged = Array.from(form.querySelectorAll('[data-include-in-report]:not(:disabled)')).some(box => String(box.checked) !== box.dataset.savedChecked);
    const boldChanged = Array.from(form.querySelectorAll('[data-value-bold]:not(:disabled)')).some(field => field.dataset.valueBold !== field.dataset.savedValueBold);
    const snapshot = resultFormSnapshot(form);
    const pendingCalculation = includeResults && Boolean(form.querySelector('[data-calculation-pending="true"]'));
    const resultsChanged = includeResults && form.dataset.keyboardSavedSnapshot != null && snapshot !== form.dataset.keyboardSavedSnapshot;
    if (reportAdditionsChanged(form) || inclusionChanged || boldChanged || resultsChanged || pendingCalculation) {
      if (form.querySelector('button[type="submit"]')?.disabled) {
        throw new Error('A result is still saving or cannot be edited. Please check it before continuing.');
      }
      await saveForm(form);
      if (resultFormSnapshot(form) !== snapshot) {
        throw new Error('Results changed while saving. Please finalize again to save the latest changes.');
      }
      markResultFormKeyboardSaved(form);
    }
  }
}

function prepareResultEntryParameters(test, savedResults = []) {
  const parameters = Array.isArray(test?.parameters) ? test.parameters.filter(p =>
    !p.showIfSaved || savedResults.some(r => normalizeCalculationParameterName(r.parameter_name)
      === normalizeCalculationParameterName(p.parameter_name) && String(r.value ?? '').trim())
  ) : [];
  const cbcName = normalizeCalculationParameterName(test?.name);
  if (['cbc', 'completebloodcount', 'cbccompletebloodcount', 'completebloodcountcbc'].includes(cbcName) && !String(test?.report_body || '').trim()) {
    const groups = [
      ['Hb(Haemoglobin)', 'Hemoglobin (Hb)', 'hemoglobin', 'haemoglobin', 'hb'], ['Erythrocytes', 'Total RBC Count', 'RBC Count'],
      ['Leukocytes', 'Leucocytes', 'Total WBC Count', 'TLC', 'Total Leucocyte Count', 'Total Leukocyte Count'],
      ['Neutrophils', 'Neutrophil'], ['Lymphocytes', 'Lymphocyte'], ['Monocytes', 'Monocyte'], ['Eosinophils', 'Eosinophil'], ['Basophils', 'Basophil'],
      ['PCV (Packed Cell Volume)', 'PCV', 'Packed Cell Volume', 'Hematocrit'], ['MCV (Mean Corpuscular Volume)', 'MCV', 'Mean Corpuscular Volume'],
      ['MCH (Mean Corpuscular Haemoglobin)', 'MCH', 'Mean Corpuscular Haemoglobin', 'Mean Corpuscular Hemoglobin'],
      ['MCHC (Mean Corpuscular Hb. Concentration)', 'MCHC', 'Mean Corpuscular Hb Concentration'], ['RDW', 'Red Cell Distribution Width'],
      ['Platelet Count', 'Platelets'],
    ].map(group => new Set(group.map(normalizeCalculationParameterName)));
    const esr = new Set(['ESR, 1st hour (Westergren method)', 'ESR', 'erythrocyte sedimentation rate', '1st Hr. (Westegren Method)', '1st Hour (Westegren Method)', '1st hour (Westergren method)', 'ESR, 1st hour', 'ESR Westergren', 'ESR (Westergren)'].map(normalizeCalculationParameterName));
    const remaining = parameters.slice(), ordered = [], shownSections = new Set();
    for (const [groupIndex, aliases] of groups.entries()) {
      const index = remaining.findIndex(parameter => aliases.has(normalizeCalculationParameterName(parameter.parameter_name)));
      if (index >= 0) {
        const parameter = remaining.splice(index, 1)[0];
        const section = groupIndex < 3 ? 'TOTAL COUNT' : groupIndex < 8 ? 'DIFFERENTIAL COUNT' : groupIndex < 13 ? 'RED BLOOD CELL INDICES' : 'PLATELET COUNT';
        ordered.push(shownSections.has(section) ? parameter : { ...parameter, cbcSection: section });
        shownSections.add(section);
      }
    }
    const last = [], extras = [];
    for (const parameter of remaining) {
      if (esr.has(normalizeCalculationParameterName(parameter.parameter_name))) last.push({ ...parameter, cbcSection: 'ESR (ERYTHROCYTE SEDIMENTATION RATE)' });
      else extras.push(parameter);
    }
    return [...ordered, ...extras, ...last];
  }
  const names = ['urinereroutineexamination', 'urinere', 'urineroutineexamination', 'routineurineexamination', 'urinalysis'];
  if (!names.includes(normalizeCalculationParameterName(test?.name))) return parameters;
  const groups = [
    ['Volume Received', 'Quantity', 'Sample Volume', 'Volume'], ['Colour', 'Color', 'Urine Colour', 'Urine Color'],
    ['Appearance / Clarity', 'Appearance', 'Clarity', 'Transparency'], ['Sediment'], ['Specific Gravity', 'Urine Specific Gravity', 'Sp Gravity'],
    ['pH', 'Urine pH', 'Reaction'], ['Glucose', 'Sugar', 'Urine Glucose', 'Urine Sugar'], ['Protein / Albumin', 'Protein', 'Albumin', 'Urine Protein', 'Urine Albumin'],
    ['Phosphate'], ['Blood / Haemoglobin', 'Blood', 'Haemoglobin', 'Hemoglobin', 'Occult Blood'], ['Bile Salts, if performed', 'Bile Salts'],
    ['Bilirubin / Bile Pigments', 'Bilirubin', 'Bile Pigments', 'Bile Pigment'], ['Urobilinogen'], ['Ketones', 'Ketone', 'Ketone Bodies'], ['Acetone'],
    ['RBC', 'R.B.C.', 'Red Blood Cells', 'Erythrocytes'], ['WBC / Pus Cells', 'WBC', 'Pus Cells', 'White Blood Cells', 'Leucocytes', 'Leukocytes'],
    ['Epithelial Cells', 'Epithelial Cell'], ['Casts', 'Cast'], ['Crystals', 'Crystal'], ['Micro Organism', 'Microorganism', 'Micro-organism'],
    ['Other Microscopic Findings', 'Other Sediment Findings', 'Others'],
  ].map(group => new Set(group.map(normalizeCalculationParameterName)));
  const optional = new Set([
    'Specimen / Collection Type', 'Specimen', 'Collection Type', 'Collection Date / Time', 'Collection Date', 'Collection Time', 'Method / Analyzer', 'Method', 'Analyzer',
    'Microscopy Preparation / Method', 'Microscopy Method', 'Preparation', 'Nitrite', 'Nitrites', 'Leukocyte Esterase', 'Leucocyte Esterase',
    'Bacteria', 'Yeast / Fungal Elements', 'Yeast', 'Fungal Elements', 'Parasites / Trichomonas, if examined', 'Parasites', 'Trichomonas', 'Mucus', 'Mucus Threads',
    'Laboratory Interpretation', 'Interpretation', 'Impression', 'Comments / Limitations', 'Comments', 'Comment', 'Remarks',
  ].map(normalizeCalculationParameterName));
  const remaining = parameters.slice();
  const ordered = [];
  for (const aliases of groups) {
    const index = remaining.findIndex(parameter => aliases.has(normalizeCalculationParameterName(parameter.parameter_name)));
    if (index >= 0) ordered.push(remaining.splice(index, 1)[0]);
  }
  for (const parameter of remaining) {
    const key = normalizeCalculationParameterName(parameter.parameter_name);
    const prior = savedResults.find(result => normalizeCalculationParameterName(result.parameter_name) === key);
    const hideUrineEntry = optional.has(key) && !String(prior?.value ?? '').trim();
    ordered.push(hideUrineEntry ? { ...parameter, hideUrineEntry: true } : parameter);
  }
  return ordered;
}

function validateWidalEntry(form) {
  const review = form.querySelector('[data-widal-review]:not(:disabled)');
  if (review && !review.checked) {
    review.focus();
    throw new Error('Review the Widal results and tick the box below the table before saving.');
  }
}

function renderWidalEntry(parameters, saved = [], disabled = false) {
  const esc = escapeResultFieldHtml;
  const results = new Map(saved.map(p => [p.parameter_name, p]));
  if (saved.length && !parameters.some(p => results.has(p.parameter_name))) {
    // A single historical titre does not specify any of the four individual results.
    return saved.map(p => renderResultParameterField(p, saved)).join('');
  }
  const fresh = !saved.length && !disabled;
  const columns = [...new Set(parameters.map(p => p.widalColumn))];
  const rows = [...new Set(parameters.map(p => p.widalRow))];
  const cell = p => {
    const previous = results.get(p.parameter_name);
    const titre = p.widalColumn === 'Titre';
    const value = previous?.value ?? (fresh && !titre ? 'Negative' : '');
    const bold = Boolean(previous?.value_bold);
    const included = ![0, false].includes(previous?.include_in_report);
    const label = esc(p.widalRow + ' ' + p.widalColumn);
    const attributes = `aria-label="${label}" data-value-bold="${bold}" data-saved-value-bold="${bold}" ${disabled ? 'disabled' : ''}`;
    const input = titre
      ? `<input type="text" autocomplete="off" placeholder="Titre" value="${esc(value)}" ${attributes}>`
      : `<select data-widal-choice ${attributes}>${['', 'Negative', 'Positive'].map(option =>
          `<option value="${option}" ${value === option ? 'selected' : ''}>${option || '—'}</option>`).join('')}</select>`;
    return `<td data-parameter-row data-parameter-name="${esc(p.parameter_name)}" data-entry-mode="manual" data-bold-lower="" data-bold-upper="">
      <div class="widal-input">${input}
        <input type="checkbox" class="result-include-checkbox" data-include-in-report data-saved-checked="${included}"
          aria-label="Include ${label} in report" title="Include in report" ${included ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
      </div></td>`;
  };
  return `<div class="widal-entry"><table aria-label="Widal slide results">
    <thead><tr><th scope="col">Dilution method</th>${columns.map(c => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(label => `<tr><th scope="row">${esc(label)}</th>${parameters.filter(p => p.widalRow === label).map(cell).join('')}</tr>`).join('')}</tbody>
  </table></div>
  ${fresh ? '<label class="widal-review"><input type="checkbox" data-widal-review> I have checked all Widal results, including the preset negatives.</label>' : ''}`;
}

let resultChoiceId = 0;
async function loadResultEntryCatalogue(tests) {
  const ids = [...new Set(tests.map(test => Number(test.test_id)).filter(id => Number.isSafeInteger(id) && id > 0))];
  const byId = new Map();
  for (let start = 0; start < ids.length; start += 400) {
    const batch = ids.slice(start, start + 400);
    const data = await API.request(`/api/tests?resultEntry=1&testIds=${batch.join(',')}`);
    for (const item of data.tests) byId.set(Number(item.id), item);
  }

  // Older visits may refer to a retired format or have only a test name.
  // Keep the established exact-name fallback and the visit's original order.
  const catalogue = new Map();
  for (const test of tests) {
    const id = Number(test.test_id);
    let matched = byId.get(id);
    if (!matched && test.name) {
      const data = await API.request(`/api/tests?query=${encodeURIComponent(test.name)}&resultEntry=1`);
      matched = data.tests.find(item => Number(item.id) === id) || data.tests.find(item => item.name === test.name);
    }
    catalogue.set(test, matched);
  }
  return catalogue;
}

function renderResultEntryFields(test, saved, dates, visitTest, disabled) {
  const parameters = prepareResultEntryParameters(test, saved);
  if (parameters[0]?.widalRow) return renderWidalEntry(parameters, saved, disabled);
  const field = p => p ? renderResultParameterField(p, saved, dates) : '<span></span>';
  const start = parameters.findIndex(p => p.cbcSection === 'DIFFERENTIAL COUNT');
  if (start >= 0 && visitTest) {
    let after = start + 1;
    while (after < parameters.length && !parameters[after].cbcSection) after++;
    let addition;
    try { addition = JSON.parse(visitTest.cbc_differential_json || '{}'); } catch { addition = {}; }
    const panel = renderResultAdditionalText({
      id: visitTest.id,
      additional_report_text: addition?.text,
      additional_report_rows_json: addition?.rows,
      additional_report_blocks_json: addition?.blocks,
    }, disabled, 'differential');
    return parameters.slice(0, after).map(field).join('') + panel + parameters.slice(after).map(field).join('');
  }
  if (!parameters.some(p => p.semenField)) return parameters.map(field).join('');
  const details = parameters.filter(p => !p.semenExtra && !p.semenField?.time && !p.semenField?.displayUnit);
  const unit = parameters.find(p => p.semenField?.displayUnit);
  const timed = parameters.filter(p => p.semenField?.time);
  const extras = parameters.filter(p => p.semenExtra);
  const showExtras = extras.some(p => saved.some(r => r.parameter_name === p.parameter_name && r.value));
  const rows = [...new Set(timed.map(p => p.semenField.time))].map(time => {
    const cell = side => field(timed.find(p => p.semenField.time === time && p.semenField.side === side));
    return `<span>${escapeResultFieldHtml(time)}</span>${cell('Motile')}${cell('Non-motile')}`;
  });
  return details.map(p => {
    if (!unit || p.semenField?.label !== 'Sperm Count' || !/^million\/ml$/i.test(p.unit)) return field(p);
    const litres = saved.some(r => r.parameter_name === unit.parameter_name && r.value === 'million/L');
    return field(p) + `<label class="semen-unit" data-parameter-row data-parameter-name="${escapeResultFieldHtml(unit.parameter_name)}">
      Print sperm count in
      <select data-semen-unit><option value="">million/mL</option><option ${litres ? 'selected' : ''} value="million/L">million/L (×1,000)</option></select>
      <input type="hidden" value="${litres ? 'million/L' : ''}" data-saved-result-value="${litres ? 'million/L' : ''}" />
    </label>`;
  }).join('') + (rows.length ? `<div class="semen-grid"><strong>Time</strong><strong>Motile (%)</strong><strong>Non-motile (%)</strong>${rows.join('')}</div>` : '')
    + (extras.length ? `<details ${showExtras ? 'open' : ''}><summary>Additional parameters</summary><div class="stack">${extras.map(field).join('')}</div></details>` : '');
}

function renderResultParameterField(parameter, savedResults = [], dateDefaults = {}) {
  const parameterName = String(parameter.parameter_name || "");
  const isHeader = [
    "CBC (Complete Blood Count)",
    "TLC (Total Leukocytes Count)",
    "DLC (Differential Leukocytes Count)",
    "ESR (Erythrocyte Sedimentation Rate)",
    "RBC COUNT",
    "PROTHROMBIN TIME STUDIES"
  ].includes(parameterName);
  const savedResult = savedResults.find((result) =>
    normalizeCalculationParameterName(result.parameter_name) === normalizeCalculationParameterName(parameterName)
  );
  const options = parameter.entryOptions || parameter.semenField?.options;
  const entryLabel = parameter.entryLabel || parameter.semenField?.label || parameterName;
  const choiceId = options ? 'result-options-' + ++resultChoiceId : '';
  const normalizedParameterName = parameterName.toLowerCase();
  const isDate = Object.prototype.hasOwnProperty.call(dateDefaults, parameterName);
  const value = savedResult?.value ?? (isDate ? dateDefaults[parameterName] : normalizedParameterName.includes("sample type")
    ? "Blood"
    : "");
  const valueBold = savedResult?.value_bold === 1 || savedResult?.value_bold === true;
  const shownBold = valueBold || savedResult?.auto_bold === 1 || savedResult?.auto_bold === true;
  const entryMode = parameter.entry_mode === "calculated" ? "calculated" : "manual";
  const manualOverride = entryMode === "calculated" && savedResult?.entry_mode === "manual";
  const attributes = `data-parameter-row data-parameter-name="${escapeResultFieldHtml(parameterName)}" data-unit="${escapeResultFieldHtml(parameter.unit || "")}" data-range="${escapeResultFieldHtml(parameter.normal_range || "")}" data-bold-lower="${escapeResultFieldHtml(parameter.bold_lower_limit ?? '')}" data-bold-upper="${escapeResultFieldHtml(parameter.bold_upper_limit ?? '')}" data-entry-mode="${entryMode}" data-manual-override="${manualOverride ? "true" : "false"}" data-calculation-formula="${escapeResultFieldHtml(parameter.calculation_formula || "")}" data-calculation-precision="${escapeResultFieldHtml(parameter.calculation_precision ?? 2)}"`;
  const headerStyle = "grid-column: 1 / -1; background: #f8fafc; padding: 10px; border-radius: 4px; font-weight: bold; margin-top: 10px; border-bottom: 2px solid #ddd;";
  const isLongText = parameter.multiline === true || parameterName.toLowerCase().includes("peripheral smear")
    || [
      "clinical data",
      "clinical details",
      "clinical history",
      "specimen",
      "diagnosis",
      "final diagnosis",
      "note",
      "comment",
      "comments",
      "gross description",
      "microscopic description",
      "findings",
      "result / findings",
      "impression",
      "advice",
      "organism isolated",
      "antibiotic sensitivity",
      "antimicrobial susceptibility",
      "drug sensitivity",
    ].includes(parameterName.toLowerCase());

  return `
    ${parameter.cbcSection || parameter.routineSection ? `<div class="result-section-heading">${escapeResultFieldHtml(parameter.cbcSection || parameter.routineSection)}</div>` : ''}
    <div class="result-parameter ${isHeader ? "header-param" : ""}" ${attributes} ${parameter.hideUrineEntry ? 'hidden' : ''} style="${isHeader ? headerStyle : ""}">
      <span>${escapeResultFieldHtml(entryLabel)}${isHeader || parameter.hideReference ? "" : `<br /><small>${escapeResultFieldHtml(parameter.normal_range || "-")} ${escapeResultFieldHtml(parameter.unit || "")}</small>`}</span>
      ${isHeader ? "<span></span>" : (isLongText && !options
        ? `<textarea placeholder="Enter result" class="${shownBold ? 'result-value-bold' : ''}" data-saved-result-value="${escapeResultFieldHtml(value)}" data-value-bold="${valueBold}" data-saved-value-bold="${valueBold}" style="width: 100%; min-height: 60px;">${escapeResultFieldHtml(value)}</textarea>`
        : `<input ${options ? 'autocomplete="off" list="' + choiceId + '"' : ''} aria-label="${escapeResultFieldHtml(entryLabel)}" ${isDate ? 'type="date"' : 'placeholder="Enter value"'} class="${shownBold ? 'result-value-bold' : ''}" data-saved-result-value="${escapeResultFieldHtml(value)}" data-value-bold="${valueBold}" data-saved-value-bold="${valueBold}" value="${escapeResultFieldHtml(value)}" />`)}
      ${options ? `<datalist id="${choiceId}">${options.map(v => '<option value="' + escapeResultFieldHtml(v) + '"></option>').join('')}</datalist>` : ''}
      <input class="result-include-checkbox" type="checkbox" data-include-in-report data-saved-checked="${savedResult?.include_in_report === 0 || savedResult?.include_in_report === false ? 'false' : 'true'}" aria-label="Include ${escapeResultFieldHtml(entryLabel)} in report" ${savedResult?.include_in_report === 0 || savedResult?.include_in_report === false ? '' : 'checked'} />
    </div>
  `;
}

function attachSputumSensitivity(panel, values, field, canEdit) {
  const pairs = window.UrineCulture.sensitivityPairs(values);
  panel.insertAdjacentHTML('beforeend', `
    <div class="result-section-heading">Antibiotic sensitivity</div>
    <small>Only rows with both fields filled and ticked will print.</small>
    <div class="stack" data-sensitivity-rows></div>
    ${canEdit ? '<button type="button" class="secondary-btn" data-add-antibiotic>Add antibiotic</button>' : ''}`);
  const list = panel.querySelector('[data-sensitivity-rows]');
  let nextId = 1;
  function add(id, focus = false) {
    nextId = Math.max(nextId, id + 1);
    const row = document.createElement('div');
    row.className = 'sputum-sensitivity-row';
    row.innerHTML = field('Antibiotic ' + id) + field('Sensitivity ' + id);
    if (canEdit) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'secondary-btn';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove antibiotic ' + id);
      remove.addEventListener('click', () => row.remove());
      row.append(remove);
    }
    list.append(row);
    if (focus) {
      attachParameterCalculations(row);
      row.querySelectorAll('[data-value-bold]').forEach(input => {
        input.setAttribute('aria-label', input.closest('[data-parameter-row]').dataset.parameterName);
      });
      row.querySelector('[data-value-bold]').focus();
    }
  }
  for (const pair of pairs) add(pair.id);
  if (!pairs.length && canEdit) add(1);
  panel.querySelector('[data-add-antibiotic]')?.addEventListener('click', () => add(nextId, true));
}

function attachCultureEntry(holder, test, catalogue, canEdit) {
  const cs = window.UrineCulture?.forTest(test);
  if (!cs) return false;
  const combined = window.UrineCulture.matchesCombined(test);
  const saved = test.results || [];
  const savedFormat = cs.formatOf(saved);
  if (combined && !Array.isArray(test.routine_parameters)) return false;
  // Keep old free-text reports editable in their original layout.
  const legacy = !savedFormat && saved.some(row => String(row.value ?? '').trim());
  if (!savedFormat && !canEdit) return false;
  holder.innerHTML = `
    ${combined ? '<div class="result-section-heading">Urine RE · Routine examination</div><div class="stack" data-routine-fields></div><div class="result-section-heading">Urine C/S · Culture and sensitivity</div>' : ''}
    <label class="stack">${cs.label} report format
      <select data-culture-format="${cs.label}" ${canEdit ? '' : 'disabled'}>
        <option value="" ${legacy ? '' : 'disabled'}>${legacy ? 'Existing report' : 'Choose a format'}</option>
        <option>Growth</option><option>No growth</option>
      </select>
    </label>
    ${legacy ? '<small data-legacy-culture-warning hidden>Saving a new format replaces the existing report values. Review the original before saving.</small>' : ''}
    <div data-culture-fields class="stack"></div>`;
  if (combined) {
    // Keep RE outside the replaceable C/S panel so switching formats keeps the draft.
    const routine = holder.querySelector('[data-routine-fields]');
    const re = { id: test.test_id, name: 'Urine RE', parameters: test.routine_parameters };
    routine.innerHTML = prepareResultEntryParameters(re, saved)
      .map(parameter => renderResultParameterField(parameter, saved)).join('');
    if (!canEdit) routine.querySelectorAll('input, textarea').forEach(input => { input.disabled = true; });
    attachParameterCalculations(routine);
    attachUrineResultSuggestions(routine, re, canEdit);
    attachResultDefaults(routine, re.parameters, canEdit);
  }
  const select = holder.querySelector('[data-culture-format]');
  const area = holder.querySelector('[data-culture-fields]');
  const drafts = new Map();
  function render(format) {
    // Only the active panel participates in save, keyboard navigation and printing.
    if (legacy) holder.querySelector('[data-legacy-culture-warning]').hidden = !format;
    area.replaceChildren();
    if (drafts.has(format)) return area.append(drafts.get(format));
    if (!format && !legacy) return;
    const panel = document.createElement('div');
    panel.className = 'stack urine-cs-panel';
    if (!format) {
      const parameters = catalogue?.parameters?.length ? catalogue.parameters : saved;
      panel.innerHTML = parameters.map(p => renderResultParameterField(p, saved)).join('');
    } else {
      const template = cs.templates[format];
      const values = savedFormat === format ? saved : Object.entries(template.text)
        .map(([parameter_name, value]) => ({ parameter_name, value }));
      const field = name => renderResultParameterField({ parameter_name: name, multiline: name === 'Culture Method' }, values);
      panel.innerHTML = template.fields.map(field).join('');
      if (format === 'Growth' && cs.key === 'sputum') {
        attachSputumSensitivity(panel, values, field, canEdit);
      } else if (format === 'Growth') {
        const row = panel.querySelector('[data-parameter-name="Organism Isolated"]');
        const organism = row.querySelector('[data-value-bold]');
        row.insertAdjacentHTML('beforebegin', `<label class="stack">Impression · Culture shows the growth of
          <select data-culture-organism ${canEdit ? '' : 'disabled'}>
            <option value="">Choose an organism or type below</option>
            ${cs.organisms.map(name => '<option>' + escapeResultFieldHtml(name) + '</option>').join('')}
          </select></label>`);
        const picker = panel.querySelector('[data-culture-organism]');
        const syncPicker = () => { picker.value = cs.organisms.includes(organism.value) ? organism.value : ''; };
        syncPicker();
        organism.addEventListener('input', syncPicker);
        picker.addEventListener('change', () => {
          if (picker.value) {
            organism.value = picker.value;
            organism.dispatchEvent(new Event('input', { bubbles: true }));
          }
          organism.focus();
        });
        const listId = holder.id + '-sensitivity';
        panel.insertAdjacentHTML('beforeend', `
          <div class="result-section-heading">Antibiotic sensitivity</div>
          <small>${cs.legend}</small>
          <datalist id="${listId}"><option value="HS"></option><option value="MS"></option><option value="R"></option></datalist>
          <div class="urine-cs-drugs">${cs.columns.map(column => '<div>' + column.map(field).join('') + '</div>').join('')}</div>`);
        panel.querySelectorAll('.urine-cs-drugs [data-value-bold]').forEach(input => {
          input.setAttribute('list', listId);
          input.placeholder = '—';
          input.autocomplete = 'off';
        });
      }
      // Store the choice alongside the results, after the user-editable fields.
      panel.insertAdjacentHTML('beforeend', `<div hidden data-parameter-row data-parameter-name="${cs.marker}"><input type="hidden" value="${format}"></div>`);
    }
    panel.querySelectorAll('[data-parameter-row]').forEach(row => {
      const input = row.querySelector('[data-value-bold]');
      if (input) input.setAttribute('aria-label', row.dataset.parameterName);
    });
    if (!canEdit) panel.querySelectorAll('input, textarea').forEach(input => { input.disabled = true; });
    area.append(panel);
    drafts.set(format, panel);
    attachParameterCalculations(panel);
  }
  select.value = savedFormat || '';
  render(select.value);
  select.addEventListener('change', () => render(select.value));
  return true;
}

function markCultureSaved(form, parameters) {
  const warning = form.querySelector('[data-legacy-culture-warning]');
  if (!warning || !window.UrineCulture.profiles.some(profile => profile.formatOf(parameters))) return;
  const select = form.querySelector('[data-culture-format]');
  select.options[0].disabled = true;
  warning.textContent = 'The original report has been replaced. Only the selected format will be saved.';
}

function validateCultureEntry(form) {
  const choice = form.querySelector('[data-culture-format]');
  if (choice && !choice.value && !form.querySelector('[data-legacy-culture-warning]')) {
    throw new Error(`Choose Growth or No growth for ${choice.dataset.cultureFormat} before saving.`);
  }
}

function attachUrineResultSuggestions(holder, test, canEdit) {
  const names = ['urinereroutineexamination', 'urinere', 'urineroutineexamination', 'routineurineexamination', 'urinalysis'];
  const testId = Number(test?.id);
  if (!canEdit || !holder || !Number.isInteger(testId) || testId <= 0) return;
  if (!names.includes(normalizeCalculationParameterName(test.name)) && !test.parameters?.some(p => 'routineSection' in p)) return;
  API.request(`/api/visits/urine-result-suggestions/${testId}`).then(data => {
    if (!holder.isConnected) return;
    const suggestions = data?.suggestions || {};
    holder.querySelectorAll('[data-parameter-row]').forEach(row => {
      const values = suggestions[normalizeCalculationParameterName(row.dataset.parameterName)];
      const input = row.querySelector('input:not([type=checkbox]), textarea');
      if (!input || input.disabled || input.hasAttribute('list') || !Array.isArray(values) || !values.length) return;
      const menu = document.createElement('div');
      menu.className = 'urine-result-suggestions';
      menu.hidden = true;
      menu.setAttribute('role', 'listbox');
      menu.setAttribute('aria-label', `Previously used ${row.dataset.parameterName} values`);
      row.appendChild(menu);
      let activeIndex = -1;
      const hide = () => { activeIndex = -1; menu.hidden = true; menu.replaceChildren(); };
      const show = (filter = '') => {
        activeIndex = -1;
        const query = String(filter).trim().toLocaleLowerCase();
        const matches = values.filter(value => typeof value === 'string' && (!query || value.toLocaleLowerCase().includes(query))).slice(0, 12);
        menu.replaceChildren();
        matches.forEach(value => {
          const option = document.createElement('button');
          option.type = 'button';
          option.className = 'urine-result-suggestion';
          option.setAttribute('role', 'option');
          option.textContent = value;
          option.addEventListener('mousedown', event => event.preventDefault());
          option.addEventListener('click', () => {
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            hide();
            input.focus();
          });
          menu.appendChild(option);
        });
        menu.hidden = !matches.length;
      };
      input.setAttribute('autocomplete', 'off');
      input.addEventListener('focus', () => show());
      input.addEventListener('click', () => show());
      input.addEventListener('input', () => show(input.value));
      input.addEventListener('blur', () => window.setTimeout(hide, 150));
      input.addEventListener('keydown', event => {
        if (event.key === 'Escape') { hide(); return; }
        if (menu.hidden || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        const options = Array.from(menu.querySelectorAll('button'));
        if (!options.length) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); event.stopPropagation();
          const direction = event.key === 'ArrowDown' ? 1 : -1;
          activeIndex = activeIndex < 0 ? (direction > 0 ? 0 : options.length - 1) : (activeIndex + direction + options.length) % options.length;
          options.forEach((option, index) => { option.classList.toggle('keyboard-active', index === activeIndex); option.setAttribute('aria-selected', String(index === activeIndex)); });
          options[activeIndex].scrollIntoView?.({ block: 'nearest' });
        } else if (event.key === 'Enter' && activeIndex >= 0) {
          event.preventDefault(); event.stopPropagation(); options[activeIndex].click();
        }
      });
      if (document.activeElement === input) show();
    });
  }).catch(() => { /* Result entry remains available if suggestions cannot load. */ });
}

function attachResultDefaults(holder, parameters, canEdit) {
  const defaults = new Map((parameters || [])
    .filter(p => p.entry_mode !== 'calculated' && String(p.default_result ?? '').trim())
    .map(p => [normalizeCalculationParameterName(p.parameter_name), String(p.default_result)]));
  if (!canEdit || !defaults.size) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary-btn';
  button.textContent = 'Apply default values';
  const status = document.createElement('small');
  status.className = 'result-template-note';
  status.setAttribute('role', 'status');
  holder.before(button, status);
  button.addEventListener('click', () => {
    let applied = 0;
    holder.querySelectorAll('[data-parameter-row]').forEach(row => {
      const input = row.querySelector('input:not([type=checkbox]), textarea');
      const value = defaults.get(normalizeCalculationParameterName(row.dataset.parameterName));
      if (!input || row.hidden || input.disabled || input.value.trim() || value === undefined || row.dataset.entryMode === 'calculated') return;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const marker = document.createElement('small');
      marker.className = 'result-template-note';
      marker.textContent = 'Default value — verify';
      row.querySelector('span')?.append(marker);
      input.addEventListener('input', () => marker.remove(), { once: true });
      applied++;
    });
    status.textContent = applied ? `${applied} default value${applied === 1 ? '' : 's'} applied. Verify against the patient's actual results.` : 'No empty fields with defaults to fill.';
  });
}

function attachParameterCalculations(container) {
  container.querySelectorAll('[data-semen-unit]').forEach(select => {
    select.addEventListener('change', () => {
      const input = select.parentElement.querySelector('input');
      input.value = select.value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  });
  const rows = Array.from(container.querySelectorAll("[data-parameter-row]"));
  const inputs = new Map();
  const calculatedRows = rows.filter((row) => row.dataset.entryMode === "calculated");
  const refreshBold = (row, input) => {
    if (input.dataset.widalChoice !== undefined) input.classList.toggle('widal-positive', input.value === 'Positive');
    const text = input.value.trim();
    const number = Number(text);
    const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) && Number.isFinite(number);
    const lower = row.dataset.boldLower;
    const upper = row.dataset.boldUpper;
    const automatic = numeric && ((lower !== '' && number < Number(lower)) || (upper !== '' && number > Number(upper)));
    input.classList.toggle('result-value-low', numeric && lower !== '' && number < Number(lower));
    input.classList.toggle('result-value-high', numeric && upper !== '' && number > Number(upper));
    input.classList.toggle('result-value-bold', input.dataset.valueBold === 'true' || automatic);
  };

  rows.forEach((row) => {
    const input = row.querySelector("input:not([type=checkbox]), textarea, [data-widal-choice]");
    if (!input) return;

    inputs.set(normalizeCalculationParameterName(row.dataset.parameterName), input);
    input.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        const bold = input.dataset.valueBold !== 'true';
        input.dataset.valueBold = String(bold);
        refreshBold(row, input);
      }
    });
    input.addEventListener("input", () => {
      if (row.dataset.entryMode === "calculated") {
        row.dataset.manualOverride = "true";
        input.classList.add("manual-calculation-override");
        input.title = "Manual override of the calculated value";
        const note = row.querySelector(".auto-calculated-note");
        if (note) note.textContent = "Manual override";
      }
      calculate();
    });
  });

  calculatedRows.forEach((row) => {
    const input = row.querySelector("input:not([type=checkbox]), textarea");
    if (!input) return;

    input.classList.add("auto-calculated-input");
    if (row.dataset.manualOverride === "true") {
      input.classList.add("manual-calculation-override");
      input.title = "Manual override of the calculated value";
    } else {
      input.placeholder = "Calculated automatically";
      input.title = "Calculated automatically from the source values; type to override";
    }

    const labelText = row.querySelector("span");
    if (labelText && !labelText.querySelector(".auto-calculated-note")) {
      const note = document.createElement("small");
      note.className = "auto-calculated-note";
      note.textContent = row.dataset.manualOverride === "true" ? "Manual override" : "Auto-calculated — editable";
      labelText.append(note);
    }
  });

  function calculateFormula(formula, outputRow) {
    if (typeof LipidCalculations !== 'undefined') {
      const fields = new Map(rows.map(row => [normalizeCalculationParameterName(row.dataset.parameterName), {
        value: row.querySelector('input:not([type=checkbox]), textarea')?.value,
        unit: row.dataset.unit,
      }]));
      const lipidValue = LipidCalculations.evaluate(formula, fields, outputRow.dataset.unit);
      if (lipidValue !== undefined) return lipidValue;
    }
    const conditionalMatch = String(formula || "").trim().match(
      /^IF\s*\(\s*\{([^{}]+)\}\s*(>=|<=|>|<|==|=|!=)\s*(-?\d+(?:\.\d+)?)\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*\)$/i
    );
    if (conditionalMatch) {
      const [, parameterName, operator, target, whenTrue, whenFalse] = conditionalMatch;
      const sourceValue = Number.parseFloat(inputs.get(normalizeCalculationParameterName(parameterName))?.value);
      if (!Number.isFinite(sourceValue)) return null;

      const targetValue = Number(target);
      const matches = {
        ">": sourceValue > targetValue,
        ">=": sourceValue >= targetValue,
        "<": sourceValue < targetValue,
        "<=": sourceValue <= targetValue,
        "=": sourceValue === targetValue,
        "==": sourceValue === targetValue,
        "!=": sourceValue !== targetValue,
      }[operator];
      return matches ? whenTrue : whenFalse;
    }

    let hasMissingValue = false;
    const expression = String(formula || "").replace(/\{([^{}]+)\}/g, (_match, parameterName) => {
      const value = Number.parseFloat(inputs.get(normalizeCalculationParameterName(parameterName))?.value);
      if (!Number.isFinite(value)) {
        hasMissingValue = true;
        return "0";
      }
      return String(value);
    });

    if (hasMissingValue || !expression || !/^[\d\s.+\-*\/()%]+$/.test(expression)) {
      return null;
    }

    try {
      const value = Function(`"use strict"; return (${expression});`)();
      return Number.isFinite(value) ? value : null;
    } catch (_error) {
      return null;
    }
  }

  function calculate() {
    // A calculated parameter can depend on another calculated parameter, so
    // repeat the pass until all formulas have had a chance to resolve.
    for (let pass = 0; pass < calculatedRows.length; pass += 1) {
      calculatedRows.forEach((row) => {
        const input = row.querySelector("input:not([type=checkbox]), textarea");
        if (!input) return;
        if (row.dataset.manualOverride === "true") return;

        const value = calculateFormula(row.dataset.calculationFormula, row);
        if (value === null) {
          input.value = "";
          if (/^LIPID_/.test(row.dataset.calculationFormula || '')) input.dataset.calculationPending = String(input.value !== input.dataset.savedResultValue);
          if (/^LIPID_/.test(row.dataset.calculationFormula || '')) {
            const note = row.querySelector('.auto-calculated-note');
            if (note) note.textContent = row.dataset.calculationFormula === 'LIPID_NON_HDL'
              ? 'Unavailable: check total cholesterol and HDL in mg/dL.'
              : 'Unavailable: check mg/dL inputs; Friedewald requires triglycerides below 400 mg/dL.';
          }
          return;
        }

        if (/^LIPID_/.test(row.dataset.calculationFormula || '')) {
          const note = row.querySelector('.auto-calculated-note');
          if (note) note.textContent = 'Auto-calculated - editable';
        }

        if (typeof value === "string") {
          input.value = value;
          return;
        }

        const requestedPrecision = Number(row.dataset.calculationPrecision);
        const precision = Number.isInteger(requestedPrecision)
          ? Math.min(6, Math.max(0, requestedPrecision))
          : 2;
        input.value = value.toFixed(precision);
        if (/^LIPID_/.test(row.dataset.calculationFormula || '')) input.dataset.calculationPending = String(input.value !== input.dataset.savedResultValue);
      });
    }
    rows.forEach(row => { const input = row.querySelector('input:not([type=checkbox]), textarea, [data-widal-choice]'); if (input) refreshBold(row, input); });
  }

  calculate();
  attachResultEntryKeyboardNavigation(container);
}

function attachResultEntryKeyboardNavigation(container) {
  const form = container?.closest?.("form[data-result-form]");
  if (!form || form.dataset.resultKeyboardNavigationBound === "true") return;
  form.dataset.resultKeyboardNavigationBound = "true";

  form.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.repeat) { event.preventDefault(); return; }

    if (event.target?.matches?.('button[type="submit"]') && !event.target.disabled) {
      form.dataset.keyboardSaveRequested = 'true';
      return;
    }

    const currentField = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target.matches?.('[data-widal-choice]')
      ? event.target
      : null;
    if (!currentField || currentField.readOnly || currentField.disabled) return;

    // Shift+Enter remains available for line breaks in longer narrative fields.
    if (currentField instanceof HTMLTextAreaElement && event.shiftKey) return;

    const editableFields = Array.from(form.querySelectorAll("[data-parameter-row] input:not([type=checkbox]), [data-parameter-row] textarea, [data-widal-choice], [data-widal-review]"))
      .filter((field) => !field.disabled && !field.readOnly && field.offsetParent !== null);
    const currentIndex = editableFields.indexOf(currentField);
    if (currentIndex < 0) return;

    event.preventDefault();
    const nextField = editableFields[currentIndex + 1];
    if (nextField) {
      nextField.focus({ preventScroll: true });
      nextField.select?.();
      const lightweight = document.documentElement.classList.contains("labshield-lightweight");
      nextField.scrollIntoView({ block: "center", behavior: lightweight ? "auto" : "smooth" });
      return;
    }

    const saveButton = form.querySelector('button[type="submit"]:not([disabled])');
    if (saveButton) saveButton.focus();
  });
}

function resultFormSnapshot(form) {
  return JSON.stringify({
    fields: Array.from(form.querySelectorAll('[data-parameter-row] input, [data-parameter-row] textarea, [data-widal-choice], [data-widal-review]'), input => input.type === 'checkbox' ? input.checked : input.value),
    bold: Array.from(form.querySelectorAll('[data-value-bold]'), input => input.dataset.valueBold),
    ...reportAdditionPayload(form),
  });
}

function syncSelectedResultVisit(list, visitId) {
  list?.querySelectorAll('[data-visit-id]').forEach(option => {
    const selected = visitId != null && String(option.dataset.visitId) === String(visitId);
    option.classList.toggle('is-selected-result-visit', selected);
    if (selected) option.setAttribute('aria-current', 'true'); else option.removeAttribute('aria-current');
  });
}

function showSelectedResultPatient(element, visit) {
  if (!element) return;
  element.replaceChildren();
  if (!visit) { element.hidden = true; return; }
  const label = document.createElement('span'); label.textContent = 'Selected patient';
  const name = document.createElement('strong'); name.textContent = visit.patient_name || 'Patient';
  const details = document.createElement('span');
  details.textContent = [visit.bill_no, visit.patient_code ? `Patient ID: ${visit.patient_code}` : '', visit.age != null && visit.age !== '' ? `Age: ${visit.age}` : '', visit.gender || ''].filter(Boolean).join(' · ');
  element.append(label, name, details); element.hidden = false;
}

function reportDateInputValue(value) {
  if (!value) return '';
  const text = String(value);
  const parsed = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text) ? text.replace(' ', 'T') + 'Z' : text);
  if (Number.isNaN(parsed.getTime())) return '';
  return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function applyFinalReportLock(container, dates, saveAll, finalize, finalized) {
  const locked = Boolean(finalized) && !(hasPermission('enter_blood_results') && hasAccessControl('multiple_report_edit'));
  finalize.dataset.reportLocked = String(locked);
  if (!locked) return;
  for (const area of [container, dates]) {
    area.querySelectorAll('input:not([data-report-body-visit]), textarea, select, button').forEach(field => { field.disabled = true; });
    area.querySelectorAll('[contenteditable="true"]').forEach(field => { field.contentEditable = 'false'; });
  }
  saveAll.disabled = true;
  finalize.disabled = true;
}

function renderReportDateControls(container, report, canEdit = true, visit = {}) {
  if (!container) return;
  container.innerHTML = `<div class="inline-grid"><label class="field"><span>Received on</span><input type="datetime-local" data-report-received></label><label class="field"><span>Reported on</span><input type="datetime-local" data-report-reported></label></div><p class="helper">These dates are saved with the results and do not change the registration time.</p>`;
  container.querySelector('[data-report-received]').value = reportDateInputValue(report?.display_received_at || visit.created_at);
  container.querySelector('[data-report-received]').dataset.fallbackValue = reportDateInputValue(visit.created_at);
  container.querySelector('[data-report-reported]').value = reportDateInputValue(report?.display_reported_at || report?.finalized_at || visit.report_actual_finalized_at || new Date());
  container.querySelectorAll('input').forEach(input => { input.dataset.initialValue = input.value; });
  container.querySelectorAll('input').forEach(input => { input.disabled = !canEdit; });
  container.hidden = false;
}
function refreshFinalizedReportDates(container, report, expected) {
  if (!container || !report) return;
  for (const [selector, value, key] of [
    ['[data-report-received]', report.display_received_at, 'receivedAt'],
    ['[data-report-reported]', report.display_reported_at || report.finalized_at, 'reportedAt'],
  ]) {
    const input = container.querySelector(selector);
    if (!input || input.value !== expected[key]) continue;
    if (value) input.value = reportDateInputValue(value);
    else if (key === 'receivedAt') input.value = input.dataset.fallbackValue || '';
    input.dataset.initialValue = input.value;
  }
}
function getReportDisplayDateValues(container) {
  const dates = {};
  for (const [selector, key] of [['[data-report-received]', 'receivedAt'], ['[data-report-reported]', 'reportedAt']]) {
    const input = container?.querySelector(selector);
    if (input && input.value !== input.dataset.initialValue) dates[key] = input.value ? new Date(input.value).toISOString() : null;
  }
  return dates;
}

async function saveResultsWithReportDates(form, visitId, payload) {
  const panel = form.closest('article');
  const dates = getReportDisplayDateValues(panel);
  const fields = Array.from(panel.querySelectorAll('[data-report-received], [data-report-reported]'),
    input => [input, input.value]);
  await API.request(`/api/visits/${visitId}/results`, {
    method: 'POST',
    body: JSON.stringify({ ...payload, ...dates }),
  });
  // A user may have changed a date or selected another visit during the save.
  for (const [input, value] of fields) input.dataset.initialValue = value;
}

function markResultFormKeyboardSaved(form) {
  form.dataset.keyboardSavedSnapshot = resultFormSnapshot(form);
  form.dataset.keyboardSaved = 'true';
}

function focusNextResultAfterSave(form, container, finalizeButton) {
  if (!form.isConnected || !container.contains(form)) return;
  const forms = Array.from(container.querySelectorAll('form[data-result-form]'));
  const index = forms.indexOf(form);
  const entrySelector = '[data-culture-format]:not([disabled]), [data-widal-choice]:not([disabled]), [data-parameter-row] input:not([type=checkbox]):not([disabled]), [data-parameter-row] textarea:not([disabled])';
  const later = forms.slice(index + 1).find(candidate => candidate.dataset.keyboardSaved !== 'true' && candidate.querySelector('button[type="submit"]:not([disabled])') && candidate.querySelector(entrySelector));
  const dirty = forms.find(candidate => candidate !== form && candidate.dataset.keyboardSavedSnapshot !== resultFormSnapshot(candidate) && candidate.querySelector('button[type="submit"]:not([disabled])'));
  const next = later || dirty;
  if (next) {
    const field = next.querySelector(entrySelector);
    field?.focus(); field?.select?.();
    return;
  }
  if (finalizeButton && !finalizeButton.disabled && finalizeButton.offsetParent !== null) finalizeButton.focus();
}

function attachCBCAutoCalc(container) {
  const inputs = {};
  container.querySelectorAll("[data-parameter-row]").forEach(row => {
    const name = row.dataset.parameterName;
    const input = row.querySelector("input:not([type=checkbox]), textarea");
    if (input) {
      inputs[name] = input;
      input.addEventListener("input", calculate);
    }
  });

  const getInput = (...names) => names.map(name => inputs[name]).find(Boolean);
  const markAutoCalculated = input => {
    if (!input || input.dataset.autoCalculated === "true") return;

    input.readOnly = true;
    input.dataset.autoCalculated = "true";
    input.classList.add("auto-calculated-input");
    input.placeholder = "Calculated automatically";
    input.title = "Calculated automatically from the CBC source values";
    input.setAttribute("aria-label", `${input.getAttribute("aria-label") || "Result"} (calculated automatically)`);

    const label = input.closest("[data-parameter-row]");
    const labelText = label?.querySelector("span");
    if (labelText && !labelText.querySelector(".auto-calculated-note")) {
      const note = document.createElement("small");
      note.className = "auto-calculated-note";
      note.textContent = "Auto-calculated";
      labelText.append(note);
    }
  };

  // MCV and RDW are entered from the analyzer. The fields below are derived.
  const pcvInput = getInput("PCV (Packed Cell Volume)", "Hematocrit Value, Hct");
  const mchInput = getInput("MCH (Mean Corpuscular Haemoglobin)", "Mean Cell Haemoglobin, MCH");
  const mchcInput = getInput("MCHC (Mean Corpuscular Hb. Concentration)", "Mean Cell Haemoglobin CON, MCHC");
  const absoluteInputs = [
    getInput("Absolute Neutrophil Count", "Absolute Neutrophils"),
    getInput("Absolute Lymphocyte Count", "Absolute Lymphocytes"),
    getInput("Absolute Monocyte Count", "Absolute Monocytes"),
    getInput("Absolute Eosinophil Count", "Absolute Eosinophils"),
    getInput("Absolute Basophil Count", "Absolute Basophils")
  ];

  [pcvInput, mchInput, mchcInput, ...absoluteInputs].forEach(markAutoCalculated);

  function calculate() {
    const hb = parseFloat(inputs["Hb(Haemoglobin)"]?.value || inputs["Hemoglobin"]?.value);
    const rbc = parseFloat(inputs["Erythrocytes"]?.value || inputs["Total RBC Count"]?.value);
    const wbc = parseFloat(inputs["Leukocytes"]?.value || inputs["Total Leukocyte Count"]?.value);
    const mcv = parseFloat(inputs["MCV (Mean Corpuscular Volume)"]?.value || inputs["Mean Corpuscular Volume, MCV"]?.value);
    
    // PCV (%) = (RBC × MCV) / 10
    if (pcvInput && !isNaN(rbc) && !isNaN(mcv)) {
      pcvInput.value = ((rbc * mcv) / 10).toFixed(1);
    }

    // MCV (fL) = (PCV × 10) / RBC
    const currentPCV = parseFloat(pcvInput?.value);

    // MCH (pg) = (Hb × 10) / RBC
    if (mchInput && !isNaN(hb) && !isNaN(rbc) && rbc !== 0) {
      mchInput.value = ((hb * 10) / rbc).toFixed(1);
    }

    // MCHC (g/dL) = (Hb × 100) / PCV
    if (mchcInput && !isNaN(hb) && !isNaN(currentPCV) && currentPCV !== 0) {
      mchcInput.value = ((hb * 100) / currentPCV).toFixed(1);
    }

    // Absolute counts (support both new and old names)
    const wbcVal = parseFloat(inputs["Leukocytes"]?.value || inputs["Total Leukocyte Count"]?.value);
    const wbcToUse = !isNaN(wbcVal) ? wbcVal : wbc;

    const neutInput = inputs["Neutrophils"] || inputs["Neutrophil"];
    const lymphInput = inputs["Lymphocytes"] || inputs["Lymphocyte"];
    const monoInput = inputs["Monocytes"] || inputs["Monocyte"];
    const eoInput = inputs["Eosinophils"] || inputs["Eosinophil"];
    const basoInput = inputs["Basophils"] || inputs["Basophil"];

    [
      { pct: neutInput, abs: ["Absolute Neutrophil Count", "Absolute Neutrophils"] },
      { pct: lymphInput, abs: ["Absolute Lymphocyte Count", "Absolute Lymphocytes"] },
      { pct: monoInput, abs: ["Absolute Monocyte Count", "Absolute Monocytes"] },
      { pct: eoInput, abs: ["Absolute Eosinophil Count", "Absolute Eosinophils"] },
      { pct: basoInput, abs: ["Absolute Basophil Count", "Absolute Basophils"] }
    ].forEach(pair => {
      const pctVal = parseFloat(pair.pct?.value);
      const absoluteInput = pair.abs.map(name => inputs[name]).find(Boolean);
      if (absoluteInput && !isNaN(wbcToUse) && !isNaN(pctVal)) {
        absoluteInput.value = Math.round((wbcToUse * pctVal) / 100);
      }
    });
  }

  calculate();
}

function attachLFTAutoCalc(container) {
  const inputs = {};
  container.querySelectorAll("[data-parameter-row]").forEach(row => {
    const name = row.dataset.parameterName;
    const input = row.querySelector("input:not([type=checkbox]), textarea");
    if (input) {
      inputs[name] = input;
      input.addEventListener("input", calculate);
    }
  });

  function calculate() {
    const totalBil = parseFloat(inputs["Bilirubin Total"]?.value);
    const directBil = parseFloat(inputs["Bilirubin Direct"]?.value);
    const totalProt = parseFloat(inputs["Total Protein"]?.value);
    const albumin = parseFloat(inputs["Albumin"]?.value);

    // Bilirubin Indirect = Total - Direct
    if (inputs["Bilirubin Indirect"] && !isNaN(totalBil) && !isNaN(directBil)) {
      if (document.activeElement !== inputs["Bilirubin Indirect"] && (inputs["Bilirubin Indirect"].value === "" || !isNaN(parseFloat(inputs["Bilirubin Indirect"].value)))) {
        inputs["Bilirubin Indirect"].value = Math.max(0, totalBil - directBil).toFixed(2);
      }
    }

    // Globulin = Total Protein - Albumin
    if (inputs["Globulin"] && !isNaN(totalProt) && !isNaN(albumin)) {
      if (document.activeElement !== inputs["Globulin"] && (inputs["Globulin"].value === "" || !isNaN(parseFloat(inputs["Globulin"].value)))) {
        inputs["Globulin"].value = Math.max(0, totalProt - albumin).toFixed(2);
      }
    }

    // A/G Ratio = Albumin / Globulin
    const currentGlobulin = parseFloat(inputs["Globulin"]?.value);
    if (inputs["A G Ratio"] && !isNaN(albumin) && !isNaN(currentGlobulin) && currentGlobulin !== 0) {
      if (document.activeElement !== inputs["A G Ratio"] && (inputs["A G Ratio"].value === "" || !isNaN(parseFloat(inputs["A G Ratio"].value)))) {
        inputs["A G Ratio"].value = (albumin / currentGlobulin).toFixed(2);
      }
    }
  }
}

function attachPTAutoCalc(container) {
  const inputs = {};
  container.querySelectorAll("[data-parameter-row]").forEach(row => {
    const name = row.dataset.parameterName;
    const input = row.querySelector("input:not([type=checkbox]), textarea");
    if (input) {
      inputs[name] = input;
      input.addEventListener("input", calculate);
    }
  });

  function calculate() {
    const meanPT = parseFloat(inputs["Mean Normal Prothrombin Time (PT)"]?.value);
    const patientPT = parseFloat(inputs["Patient value"]?.value);
    const isi = 1.0; // Reagent-specific constant

    if (!isNaN(meanPT) && !isNaN(patientPT) && meanPT !== 0) {
      const ratio = patientPT / meanPT;
      if (inputs["Prothrombin Ratio (PR)"] && document.activeElement !== inputs["Prothrombin Ratio (PR)"]) {
        inputs["Prothrombin Ratio (PR)"].value = ratio.toFixed(2);
      }
      if (inputs["International Normalized Ratio (INR)"] && document.activeElement !== inputs["International Normalized Ratio (INR)"]) {
        inputs["International Normalized Ratio (INR)"].value = Math.pow(ratio, isi).toFixed(2);
      }
    }
  }
}
