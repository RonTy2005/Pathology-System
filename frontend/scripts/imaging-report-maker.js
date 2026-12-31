(() => {
  const {
    RICH_PREFIX, MAX_IMAGE_DATA, reportFits, safeImageSource, wordPictures, sanitizeMarkup, preparePastedMarkup, encodeMarkup, letterheadLayout,
    buildImagingPatientHeader, formatPatientHeaderDate,
  } = ImagingReportContent;
  const state = {
    study: null, report: null, editorHeader: null, reportOutput: {}, reportDoctors: [],
    pending: [], pendingRequest: 0, allowedModalities: null, resizeObserver: null,
  };
  const savingBodies = new WeakSet();
  const pastingBodies = new WeakSet();
  let browserPdfTools = null;

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>\"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  }[character]));

  function signatureMarkup(doctor) {
    if (!doctor?.name || !/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(String(doctor.signatureDataUrl || ''))) return '';
    return `<div class="imaging-report-signature"><img src="${escapeHtml(doctor.signatureDataUrl)}" alt=""><strong>${escapeHtml(doctor.name)}</strong>${doctor.qualification ? `<span>${escapeHtml(doctor.qualification)}</span>` : ''}${doctor.registrationNo ? `<span>Reg. No: ${escapeHtml(doctor.registrationNo)}</span>` : ''}</div>`;
  }

  function doctorChoices() {
    const saved = state.report?.selectedReportDoctors || (state.report?.reportDoctor ? [state.report.reportDoctor] : []);
    const same = (a, b) => ['name', 'qualification', 'registrationNo', 'signatureDataUrl'].every(field => String(a[field] || '') === String(b[field] || ''));
    const choices = saved.map((doctor, index) => ({ ...doctor, key: `saved:${index}`, checked: true, saved: true }));
    state.reportDoctors.forEach(doctor => { if (!saved.some(item => same(item, doctor))) choices.push({ ...doctor, checked: false }); });
    return choices;
  }

  function doctorChoicesMarkup() {
    const choices = doctorChoices();
    if (!choices.length) return '<span class="helper">No Other modalities doctor signatures have been saved yet.</span>';
    return choices.map(doctor => `<label class="imaging-doctor-choice"><input type="checkbox" data-imaging-doctor value="${escapeHtml(doctor.key)}" ${doctor.checked ? 'checked' : ''}><img src="${escapeHtml(doctor.signatureDataUrl)}" alt=""><span><strong>${escapeHtml(doctor.name)}</strong><small>${escapeHtml(doctor.qualification || '')}${doctor.saved ? ' · Saved with report' : ''}</small></span></label>`).join('');
  }

  function selectedReportDoctors(editor) {
    const choices = doctorChoices();
    return Array.from(editor.querySelectorAll('[data-imaging-doctor]:checked')).map(input => choices.find(doctor => doctor.key === input.value)).filter(Boolean);
  }

  function getDepartmentKey() { return String(document.body.dataset.imagingDepartment || "").trim().toLowerCase(); }
  function setView(view, { syncHash = false } = {}) {
    const queue = document.querySelector("[data-imaging-panel='queue']");
    const maker = document.querySelector("[data-imaging-panel='report-maker']");
    const overview = document.querySelector("[data-imaging-panel='overview']");
    if (!queue || !maker) return;
    const isMaker = view === "report-maker";
    const isOverview = view === "overview" && Boolean(overview);
    queue.hidden = isMaker || isOverview;
    maker.hidden = !isMaker;
    if (overview) overview.hidden = !isOverview;
    document.querySelectorAll("[data-imaging-view]").forEach((link) => {
      link.classList.toggle("active", link.dataset.imagingView === (isOverview || isMaker ? view : "queue"));
    });
    syncSidebarNavigationGroups();
    if (syncHash && window.location.hash !== `#${view}`) window.history.replaceState(null, "", `#${view}`);
    document.dispatchEvent(new CustomEvent("labshield:imaging-view-changed", { detail: { view } }));
    if (isMaker) loadPendingReports();
  }

  function editorMarkup(reportText) {
    const stored = String(reportText || "");
    if (!stored) return "<p><br></p>";
    if (stored.startsWith(RICH_PREFIX)) return sanitizeMarkup(stored.slice(RICH_PREFIX.length)) || "<p><br></p>";
    return `<p>${escapeHtml(stored).replace(/\r?\n/g, "<br>")}</p>`;
  }

  function renderEmptyEditor(message = "Select a completed study from the list to prepare its report.") {
    state.resizeObserver?.disconnect();
    state.resizeObserver = null;
    const editor = document.getElementById("imagingReportEditor");
    if (editor) editor.innerHTML = `<div class="empty-state">${escapeHtml(message)}</div>`;
  }

  function renderPendingReports() {
    const list = document.getElementById("imagingPendingReports");
    if (!list) return;
    const search = String(document.getElementById("imagingReportPatientSearch")?.value || "").trim().toLowerCase();
    const studies = !search ? state.pending : state.pending.filter((study) => [study.patient_name, study.bill_no, study.test_name].some((value) => String(value || "").toLowerCase().includes(search)));
    if (!studies.length) {
      list.innerHTML = `<div class="empty-state">${state.pending.length ? "No completed study matches this search." : "No completed studies are waiting for a report."}</div>`;
      return;
    }
    list.innerHTML = studies.map((study) => `
      <button class="imaging-pending-report ${Number(state.study?.id || state.study?.visit_test_id) === Number(study.visit_test_id) ? "selected" : ""}" type="button" data-open-imaging-study="${study.visit_test_id}">
        <strong>${escapeHtml(study.patient_name)}</strong><span>${escapeHtml(study.test_name)}</span><small>${escapeHtml(study.bill_no)} &bull; ${study.text_report_id ? "Draft started" : "Ready to prepare"}</small>
      </button>`).join("");
    list.querySelectorAll("[data-open-imaging-study]").forEach((button) => button.addEventListener("click", () => openImagingTextReport({ visit_test_id: button.dataset.openImagingStudy })));
  }

  async function loadPendingReports() {
    const list = document.getElementById("imagingPendingReports");
    if (!list) return;
    const request = ++state.pendingRequest;
    const department = getDepartmentKey();
    state.pending = [];
    if (!department) {
      list.innerHTML = '<div class="empty-state">No modalities are assigned to this account.</div>';
      return;
    }
    list.innerHTML = '<div class="loader-container"><div class="loader"></div></div>';
    try {
      const data = await API.request(`/api/visits/imaging-text-reports/pending?department=${encodeURIComponent(department)}`);
      if (request !== state.pendingRequest) return;
      state.pending = data.studies || [];
      renderPendingReports();
    } catch (error) {
      if (request === state.pendingRequest) {
        list.innerHTML = `<p class="message error">${escapeHtml(error.message || "Unable to load completed studies")}</p>`;
      }
    }
  }

  function reportOutputMarkup(access, header, finalized, letterheadChoice = "") {
    if (!access.print && !access.download && !access.whatsapp) return "";
    return `<div class="imaging-report-output">
      <label>Letterhead <select data-imaging-output-letterhead>
        <option value="">Business default (${header.defaultReportIncludesLetterhead === false || !header.letterheadDataUrl ? "without letterhead" : "with letterhead"})</option>
        <option value="with" ${letterheadChoice === "with" ? "selected" : ""} ${header.letterheadDataUrl ? "" : "disabled"}>With letterhead</option>
        <option value="without" ${letterheadChoice === "without" ? "selected" : ""}>Without letterhead</option>
      </select></label>
      ${access.print ? '<button type="button" data-imaging-output="print">Print report</button>' : ""}
      ${access.download ? '<button type="button" data-imaging-output="download">Download PDF</button>' : ""}
      ${access.whatsapp ? `<button type="button" data-imaging-output="whatsapp" title="Share the saved, finalized report" ${finalized ? "" : "disabled"}>WhatsApp PDF</button>` : ""}
    </div>`;
  }

  function ribbonCommand(command, label, icon, toggle = false) {
    return `<button type="button" class="imaging-ribbon-icon" data-editor-command="${command}" aria-label="${label}" title="${label}"${toggle ? ' aria-pressed="false"' : ""}><span aria-hidden="true">${icon}</span></button>`;
  }

  function renderRibbon() {
    const access = state.reportOutput;
    const output = reportOutputMarkup(access, state.editorHeader, state.report?.status === "finalized");
    const alignment = ["Left", "Center", "Right", "Full"].map((side) => ribbonCommand(
      `justify${side}`, side === "Full" ? "Justify" : `Align ${side.toLowerCase()}`,
      `<span class="imaging-ribbon-align is-${side.toLowerCase()}" aria-hidden="true"><i></i><i></i><i></i><i></i></span>`, true
    )).join("");
    const styles = [["p", "Normal"], ["h1", "Heading 1"], ["h2", "Heading 2"], ["h3", "Heading 3"], ["blockquote", "Quote"]];
    return `
      <section class="imaging-editor-ribbon" aria-label="Report editor ribbon">
        <div class="imaging-ribbon-bar">
          <div class="imaging-ribbon-tabs" role="group" aria-label="Ribbon sections">
            <button type="button" data-ribbon-tab="write" aria-pressed="true">Write</button>
            <button type="button" data-ribbon-tab="insert" aria-pressed="false">Insert</button>
            <button type="button" data-ribbon-tab="view" aria-pressed="false">View</button>
            ${output ? '<button type="button" data-ribbon-tab="output" aria-pressed="false">Print &amp; share</button>' : ""}
          </div>
          <div class="imaging-ribbon-actions" role="group" aria-label="Report actions">
            ${ribbonCommand("undo", "Undo (Ctrl+Z)", "↶")}
            ${ribbonCommand("redo", "Redo (Ctrl+Y)", "↷")}
            <button type="button" id="saveImagingTextDraft" title="Save draft (Ctrl+S)">Save draft</button>
            ${access.preview ? '<button type="button" id="previewImagingTextReport">Preview</button>' : ""}
            ${access.print ? '<button type="button" id="openImagingPrintOptions" title="Print options (Ctrl+P)">Print options</button>' : ""}
            <button type="button" class="primary-btn" id="finalizeImagingTextReport">Finalize report</button>
          </div>
        </div>
        <div class="imaging-editor-toolbar" data-ribbon-panel="write" role="group" aria-label="Writing tools">
          <div class="imaging-toolbar-group" role="group" aria-label="Font">
            <div class="imaging-toolbar-row">
              <select id="imagingEditorFont" aria-label="Font family"><option>Arial</option><option>Calibri</option><option>Cambria</option><option>Georgia</option><option>Times New Roman</option><option>Verdana</option><option>Courier New</option></select>
              <select id="imagingEditorFontSize" aria-label="Font size"><option value="1">8 pt</option><option value="2">10 pt</option><option value="3" selected>12 pt</option><option value="4">14 pt</option><option value="5">18 pt</option><option value="6">24 pt</option><option value="7">36 pt</option></select>
            <input id="imagingEditorCustomSize" type="number" min="8" max="72" placeholder="pt" title="Custom paragraph font size in points" aria-label="Custom paragraph font size in points">
            </div>
            <div class="imaging-toolbar-row">
              ${ribbonCommand("bold", "Bold (Ctrl+B)", "<b>B</b>", true)}
              ${ribbonCommand("italic", "Italic (Ctrl+I)", "<i>I</i>", true)}
              ${ribbonCommand("underline", "Underline (Ctrl+U)", "<u>U</u>", true)}
              ${ribbonCommand("strikeThrough", "Strikethrough", "<s>ab</s>", true)}
              ${ribbonCommand("subscript", "Subscript", "x<sub>2</sub>", true)}
              ${ribbonCommand("superscript", "Superscript", "x<sup>2</sup>", true)}
              <label class="imaging-colour-control" title="Text colour">A<input id="imagingEditorTextColor" type="color" aria-label="Text colour" value="#172b28"></label>
              <label class="imaging-colour-control" title="Highlight colour">▰<input id="imagingEditorHighlight" type="color" aria-label="Highlight colour" value="#fff0a8"></label>
              ${ribbonCommand("removeFormat", "Clear formatting", "A×")}
            </div>
            <small aria-hidden="true">Font</small>
          </div>
          <div class="imaging-toolbar-group" role="group" aria-label="Paragraph">
            <div class="imaging-toolbar-row">
              ${ribbonCommand("insertUnorderedList", "Bulleted list", "• ≡", true)}
              ${ribbonCommand("insertOrderedList", "Numbered list", "1 ≡", true)}
              ${ribbonCommand("outdent", "Decrease indent", "⇤")}
              ${ribbonCommand("indent", "Increase indent", "⇥")}
            </div>
            <div class="imaging-toolbar-row">
              ${alignment}
              <select id="imagingEditorLineHeight" aria-label="Line spacing" title="Line spacing"><option value="1">1.0</option><option value="1.15">1.15</option><option value="1.5" selected>1.5</option><option value="2">2.0</option></select>
            </div>
            <small aria-hidden="true">Paragraph</small>
          </div>
          <div class="imaging-toolbar-group imaging-toolbar-styles" role="group" aria-label="Paragraph styles">
            <div class="imaging-style-gallery">
              ${styles.map(([value, label]) => `<button type="button" data-editor-command="formatBlock" data-editor-value="${value}" class="imaging-style-${value}" aria-pressed="${value === "p"}">${label}</button>`).join("")}
            </div>
            <small aria-hidden="true">Styles</small>
          </div>
        </div>
        <div class="imaging-editor-toolbar" data-ribbon-panel="insert" role="group" aria-label="Insert tools" hidden>
          <div class="imaging-toolbar-group" role="group" aria-label="Table"><div class="imaging-toolbar-row">
            <label>Rows <input id="imagingTableRows" type="number" min="1" max="30" value="3"></label>
            <label>Columns <input id="imagingTableColumns" type="number" min="1" max="12" value="2"></label>
            <button type="button" id="insertImagingEditorTable">Insert table</button>
          </div><small aria-hidden="true">Table</small></div>
          <div class="imaging-toolbar-group" role="group" aria-label="Breaks"><div class="imaging-toolbar-row">
            <button type="button" id="insertImagingPageBreak" title="Page break (Ctrl+Enter)">Page break</button>
            <button type="button" data-editor-command="insertHorizontalRule">Divider</button>
          </div><small aria-hidden="true">Breaks</small></div>
          <div class="imaging-toolbar-group" role="group" aria-label="Symbols"><div class="imaging-toolbar-row">
            <button type="button" data-editor-command="insertText" data-editor-value="°" aria-label="Degree symbol">°</button>
            <button type="button" data-editor-command="insertText" data-editor-value="±" aria-label="Plus or minus symbol">±</button>
            <button type="button" data-editor-command="insertText" data-editor-value="×" aria-label="Multiplication symbol">×</button>
          </div><small aria-hidden="true">Symbols</small></div>
        </div>
        <div class="imaging-editor-toolbar" data-ribbon-panel="view" role="group" aria-label="View tools" hidden>
          <div class="imaging-toolbar-group" role="group" aria-label="Page view"><div class="imaging-toolbar-row">
            <select id="imagingEditorZoom" aria-label="Page zoom"><option value="fit">Fit to width</option><option value="0.75">75%</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option></select>
            <button type="button" id="toggleImagingRuler" aria-pressed="true">Ruler</button>
          </div><small aria-hidden="true">Page view</small></div>
          <div class="imaging-toolbar-group" role="group" aria-label="Find in report"><div class="imaging-toolbar-row">
            <input id="imagingEditorSearch" type="search" aria-label="Find in report" placeholder="Find text">
            <button id="imagingEditorFindNext" type="button">Find next</button>
            <span id="imagingEditorSearchResult" role="status"></span>
          </div><small aria-hidden="true">Find</small></div>
        </div>
        ${output ? `<div class="imaging-editor-toolbar imaging-output-panel" data-ribbon-panel="output" role="group" aria-label="Print and share" hidden>${output}</div>` : ""}
      </section>`;
  }

  function reportBodyMarkup(body) {
    const copy = body.cloneNode(true);
    copy.querySelectorAll("[data-imaging-page-spacer]").forEach((spacer) => spacer.remove());
    copy.querySelectorAll('[data-imaging-signature-block]').forEach(block => {
      const marker = document.createElement('hr');
      marker.dataset.imagingSignatureAlign = ['left', 'center', 'right'].includes(block.dataset.align) ? block.dataset.align : 'right';
      block.replaceWith(marker);
    });
    return copy.innerHTML;
  }

  // A4 width less the document's two 14 mm side margins.
  const RULER_WIDTH_MM = 182;
  const MIN_LINE_WIDTH_MM = 20;

  function wireParagraphRuler(scale, getParagraphs, requestPagination) {
    const markers = Array.from(scale.querySelectorAll("[data-ruler-indent]"));
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const mm = (value) => Math.round((parseFloat(value) || 0) * 25.4 / 96);
    let drag = null;

    function positions(block) {
      const style = block ? getComputedStyle(block) : null;
      const end = RULER_WIDTH_MM - MIN_LINE_WIDTH_MM;
      const left = clamp(mm(style?.marginLeft), 0, end);
      const right = RULER_WIDTH_MM - clamp(mm(style?.marginRight), 0, end - left);
      const first = clamp(left + mm(style?.textIndent), 0, right - MIN_LINE_WIDTH_MM);
      return { left, first, right };
    }

    function bounds(kind, current) {
      return kind === "right"
        ? [Math.max(current.left, current.first) + MIN_LINE_WIDTH_MM, RULER_WIDTH_MM]
        : [0, current.right - MIN_LINE_WIDTH_MM];
    }

    function show(blocks) {
      const current = positions(blocks[0]);
      for (const marker of markers) {
        const kind = marker.dataset.rulerIndent;
        const position = current[kind];
        const [min, max] = bounds(kind, current);
        const indent = kind === "right" ? RULER_WIDTH_MM - position : kind === "first" ? position - current.left : position;
        marker.style.left = (position / RULER_WIDTH_MM * 100) + "%";
        marker.tabIndex = blocks.length ? 0 : -1;
        marker.setAttribute("aria-disabled", String(blocks.length === 0));
        marker.setAttribute("aria-valuemin", String(min));
        marker.setAttribute("aria-valuemax", String(max));
        marker.setAttribute("aria-valuenow", String(position));
        marker.setAttribute("aria-valuetext", indent + " mm");
      }
    }

    function apply(kind, target, paragraphs) {
      for (const { block, current } of paragraphs) {
        const [min, max] = bounds(kind, current);
        const position = clamp(target, min, max);
        if (kind === "right") {
          block.style.marginRight = (RULER_WIDTH_MM - position) + "mm";
        } else if (kind === "first") {
          block.style.textIndent = (position - current.left) + "mm";
        } else {
          const first = clamp(position + current.first - current.left, min, max);
          block.style.marginLeft = position + "mm";
          block.style.textIndent = (first - position) + "mm";
        }
      }
      show(paragraphs.map(({ block }) => block));
      requestPagination();
    }

    for (const marker of markers) {
      const kind = marker.dataset.rulerIndent;
      const targets = () => getParagraphs().map((block) => ({ block, current: positions(block) }));
      marker.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || drag) return;
        const paragraphs = targets();
        if (!paragraphs.length) return;
        event.preventDefault();
        marker.setPointerCapture(event.pointerId);
        drag = { marker, pointerId: event.pointerId, startX: event.clientX, width: scale.getBoundingClientRect().width, delta: 0, paragraphs };
      });
      function moveMarker(event) {
        if (drag?.marker !== marker || drag.pointerId !== event.pointerId || !drag.width) return;
        const delta = Math.round((event.clientX - drag.startX) / drag.width * RULER_WIDTH_MM);
        if (drag.delta === delta) return;
        drag.delta = delta;
        apply(kind, drag.paragraphs[0].current[kind] + delta, drag.paragraphs);
      }
      function endDrag(event) {
        if (drag?.marker === marker && drag.pointerId === event.pointerId) drag = null;
      }
      marker.addEventListener("pointermove", moveMarker);
      marker.addEventListener("pointerup", (event) => {
        moveMarker(event);
        endDrag(event);
      });
      marker.addEventListener("pointercancel", endDrag);
      marker.addEventListener("lostpointercapture", endDrag);
      marker.addEventListener("keydown", (event) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        const paragraphs = targets();
        if (!paragraphs.length) return;
        event.preventDefault();
        const { current } = paragraphs[0];
        const [min, max] = bounds(kind, current);
        const step = event.shiftKey ? 5 : 1;
        const forward = event.key === "ArrowRight" || event.key === "ArrowUp";
        const target = event.key === "Home" ? min : event.key === "End" ? max : current[kind] + (forward ? step : -step);
        apply(kind, target, paragraphs);
      });
    }
    return () => { if (!drag) show(getParagraphs()); };
  }

  function createEditorPagination(page, body, layout, pageCountLabel) {
    const owner = page.ownerDocument;
    const layer = page.querySelector(".imaging-editor-paper-layer");
    const artwork = page.querySelector(".imaging-letterhead-artwork");
    const pageLength = 297;
    const pageGap = 4;
    const pitch = pageLength + pageGap;
    let scheduled = 0;
    let composing = false;
    let followCaret = false;

    function measureText(node, bottom) {
      if (!node.data.trim()) return null;
      const range = owner.createRange();
      range.selectNodeContents(node);
      if (range.getBoundingClientRect().bottom <= bottom) return null;
      let low = 1;
      let high = node.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        range.setEnd(node, middle);
        if (range.getBoundingClientRect().bottom > bottom) high = middle;
        else low = middle + 1;
      }
      let offset = low - 1;
      // Keep surrogate pairs intact if a browser reports their bounds separately.
      if (offset > 0 && /[\uDC00-\uDFFF]/.test(node.data.charAt(offset))) offset -= 1;
      return { node, offset };
    }

    function beginsBlock(node, block) {
      while (node !== block) {
        if (node.previousSibling) return false;
        node = node.parentNode;
      }
      return true;
    }

    function findBoundary(parent, bottom, usable, manualBreaks) {
      for (const node of parent.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          const match = measureText(node, bottom);
          if (match) return match;
          continue;
        }
        if (node.nodeType !== Node.ELEMENT_NODE || node.hasAttribute("data-imaging-page-spacer")) continue;
        if (node.matches("hr[data-page-break]")) {
          if (!manualBreaks.has(node)) return { node, manual: true };
          continue;
        }
        const bounds = node.getBoundingClientRect();
        if (node.matches('.imaging-signature-block, img, table[data-imaging-borderless]') && bounds.bottom > bottom && bounds.height <= usable) return { node };
        if (node.matches("tr") && bounds.bottom > bottom && bounds.height <= usable) return { node, row: true };
        if (node.matches("br, hr") && bounds.bottom > bottom) return { node };
        const nested = findBoundary(node, bottom, usable, manualBreaks);
        if (!nested) continue;
        // Put the gap between paragraphs when the whole paragraph moves.
        // This keeps the caret and placeholder line break together.
        if (!nested.manual && !nested.row && !nested.offset
          && node.matches("p, div, blockquote, h1, h2, h3, h4, h5, h6")
          && beginsBlock(nested.node, node)) return { node };
        return nested;
      }
      return null;
    }

    function clearSpacers() {
      body.querySelectorAll("[data-imaging-page-spacer]").forEach((spacer) => spacer.remove());
    }

    function insertSpacer(boundary) {
      const spacer = owner.createElement(boundary.row ? "tr" : "span");
      spacer.setAttribute("data-imaging-page-spacer", "");
      spacer.setAttribute("contenteditable", "false");
      spacer.setAttribute("aria-hidden", "true");
      const { node, offset, manual } = boundary;
      if (boundary.row) {
        const cell = spacer.insertCell();
        cell.colSpan = Array.from(node.cells).reduce((sum, current) => sum + current.colSpan, 0);
        node.before(spacer);
      } else if (node.nodeType === Node.TEXT_NODE) {
        if (offset === 0) node.before(spacer);
        else node.splitText(offset).before(spacer);
      } else if (manual) {
        node.after(spacer);
      } else {
        node.before(spacer);
      }
      return spacer;
    }

    function drawSheets(count) {
      const decoration = owner.createDocumentFragment();
      for (let index = 1; index < count; index += 1) {
        const top = index * pitch;
        const gap = owner.createElement("div");
        gap.className = "imaging-editor-sheet-gap";
        gap.style.top = `${top - pageGap}mm`;
        decoration.append(gap);
        if (artwork) {
          const image = artwork.cloneNode();
          image.style.top = `${top}mm`;
          decoration.append(image);
        }
      }
      layer.replaceChildren(decoration);
      page.style.setProperty("--imaging-editor-sheet-height", `${count * pitch - pageGap}mm`);
      if (pageCountLabel) pageCountLabel.textContent = `${count} ${count === 1 ? "page" : "pages"}`;
    }

    function keepCaretVisible() {
      const selection = owner.getSelection();
      if (owner.activeElement !== body || !selection?.isCollapsed || !selection.rangeCount || !body.contains(selection.anchorNode)) return;
      const range = selection.getRangeAt(0);
      let rect = range.getBoundingClientRect();
      if (!rect.height && range.startContainer.nodeType === Node.ELEMENT_NODE) {
        const block = range.startContainer;
        const line = block.childNodes[range.startOffset];
        rect = (line?.nodeType === Node.ELEMENT_NODE ? line : block).getBoundingClientRect();
      }
      if (!rect.height) return;
      const view = owner.defaultView;
      const margin = 16;
      if (rect.top < margin) view.scrollBy(0, rect.top - margin);
      else if (rect.bottom > view.innerHeight - margin) view.scrollBy(0, rect.bottom - view.innerHeight + margin);
    }

    function reflow() {
      scheduled = 0;
      if (composing || !body.isConnected || page.offsetWidth === 0) return;
      // Let native DOM ranges track inserted layout markers. The editable text
      // stays in the same document and is serialized without the markers.
      clearSpacers();
      const sheet = page.getBoundingClientRect();
      const pxPerMm = sheet.width / 210;
      const usable = (pageLength - layout.header - layout.footer) * pxPerMm;
      const firstBodyRoom = (sheet.top + (pageLength - layout.footer) * pxPerMm - body.getBoundingClientRect().top);
      body.style.setProperty("--imaging-first-page-body-height", `${Math.max(12, firstBodyRoom / pxPerMm)}mm`);
      const manualBreaks = new Set();
      let count = 1;
      while (count < 160) {
        const bottom = page.getBoundingClientRect().top + ((count - 1) * pitch + pageLength - layout.footer) * pxPerMm;
        const boundary = findBoundary(body, bottom + 0.5, usable, manualBreaks);
        if (!boundary) break;
        if (boundary.manual) manualBreaks.add(boundary.node);
        const spacer = insertSpacer(boundary);
        // Adding the spacer can change the viewport's scroll anchor.
        const spacerTop = spacer.getBoundingClientRect().top - page.getBoundingClientRect().top;
        const spacerHeight = (count * pitch + layout.header) * pxPerMm - spacerTop;
        // The original node may already be below the next sheet's top, for
        // example after an unusually tall block. Never add a negative spacer.
        const heightMm = Math.max(0, spacerHeight / pxPerMm);
        (boundary.row ? spacer.cells[0] : spacer).style.height = `${heightMm}mm`;
        count += 1;
      }
      drawSheets(count);
      if (followCaret) {
        followCaret = false;
        keepCaretVisible();
      }
    }

    function request() {
      if (!scheduled && !composing) scheduled = owner.defaultView.requestAnimationFrame(reflow);
    }

    function prepareForEdit() {
      // Leave only the authored content in the browser's editing range.
      clearSpacers();
      followCaret = true;
      request();
    }

    body.addEventListener("compositionstart", () => { composing = true; });
    body.addEventListener("compositionend", () => { composing = false; request(); });
    body.addEventListener("load", request, true);
    return { request, prepareForEdit };
  }

  function readClipboardImage(file) {
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const src = safeImageSource(reader.result);
        resolve(src ? { src } : null);
      };
      reader.readAsDataURL(file);
    });
  }

  function wireEditor(editor, layout) {
    const body = editor.querySelector("#imagingTextReportBody");
    const ribbon = editor.querySelector(".imaging-editor-ribbon");
    const count = editor.querySelector("#imagingEditorWordCount");
    const surface = editor.querySelector(".imaging-editor-surface");
    const zoom = editor.querySelector("#imagingEditorZoom");
    const page = editor.querySelector("#imagingWordDocument");
    const { request: requestPagination, prepareForEdit } = createEditorPagination(page, body, layout, editor.querySelector("#imagingEditorPageCount"));
    const search = editor.querySelector("#imagingEditorSearch");
    const searchResult = editor.querySelector("#imagingEditorSearchResult");
    const ruler = surface.querySelector(".imaging-editor-ruler");
    const paragraphSelector = "p,div,li,h1,h2,h3,h4,h5,h6,blockquote,td,th";
    let savedRange = null;
    let findOffset = 0;

    function updateSignatureBlock() {
      const doctors = selectedReportDoctors(editor);
      let block = body.querySelector('[data-imaging-signature-block]');
      const marker = body.querySelector('hr[data-imaging-signature-align]');
      if (!doctors.length) { block?.remove(); marker?.remove(); requestPagination(); return; }
      if (!block) {
        block = document.createElement('div');
        block.dataset.imagingSignatureBlock = '';
        block.dataset.align = marker?.dataset.imagingSignatureAlign || 'right';
        block.className = 'imaging-signature-block';
        block.contentEditable = 'false';
        block.draggable = true;
        block.tabIndex = 0;
        block.setAttribute('role', 'group');
        block.setAttribute('aria-label', 'Doctor signature block. Drag between report paragraphs; use arrow keys to move or align.');
        block.title = 'Drag to move between report paragraphs. Use left and right arrows to align.';
        if (marker) marker.replaceWith(block); else body.append(block);
      }
      block.innerHTML = `<div class="imaging-report-signatures">${doctors.map(signatureMarkup).join('')}</div>`;
      requestPagination();
    }

    let draggingSignature = false;
    body.addEventListener('dragstart', event => {
      if (!event.target.closest?.('[data-imaging-signature-block]')) return;
      draggingSignature = true;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', 'LabShield signature block');
    });
    body.addEventListener('dragend', () => { draggingSignature = false; });
    body.addEventListener('dragover', event => { if (draggingSignature) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } });
    body.addEventListener('drop', event => {
      if (!draggingSignature) return;
      event.preventDefault();
      const block = body.querySelector('[data-imaging-signature-block]');
      if (!block) return;
      const candidates = Array.from(body.children).filter(child => child !== block && !child.hasAttribute('data-imaging-page-spacer'));
      const target = candidates.find(child => event.clientY < child.getBoundingClientRect().bottom);
      const beforeTarget = target && event.clientY < target.getBoundingClientRect().top + target.getBoundingClientRect().height / 2;
      prepareForEdit();
      if (target) {
        if (beforeTarget) target.before(block); else target.after(block);
      } else body.append(block);
      const rect = body.getBoundingClientRect();
      const ratio = (event.clientX - rect.left) / rect.width;
      block.dataset.align = ratio < 1 / 3 ? 'left' : ratio < 2 / 3 ? 'center' : 'right';
      draggingSignature = false;
      requestPagination();
      body.dispatchEvent(new Event('input', { bubbles: true }));
    });
    body.addEventListener('keydown', event => {
      const block = event.target.closest?.('[data-imaging-signature-block]');
      if (!block || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation(); prepareForEdit();
      if (event.key === 'ArrowLeft') block.dataset.align = block.dataset.align === 'right' ? 'center' : 'left';
      if (event.key === 'ArrowRight') block.dataset.align = block.dataset.align === 'left' ? 'center' : 'right';
      if (event.key === 'ArrowUp' && block.previousElementSibling) block.previousElementSibling.before(block);
      if (event.key === 'ArrowDown' && block.nextElementSibling) block.nextElementSibling.after(block);
      block.focus(); requestPagination(); body.dispatchEvent(new Event('input', { bubbles: true }));
    });

    function rememberSelection() {
      const selection = window.getSelection();
      if (selection.rangeCount && body.contains(selection.anchorNode) && body.contains(selection.focusNode)) {
        savedRange = selection.getRangeAt(0).cloneRange();
      }
    }

    function restoreSelection() {
      body.focus({ preventScroll: true });
      const range = savedRange && body.contains(savedRange.commonAncestorContainer) ? savedRange : document.createRange();
      if (range !== savedRange) {
        range.selectNodeContents(body);
        range.collapse(false);
      }
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return range;
    }

    function selectedParagraphs(range) {
      if (range.collapsed) {
        const container = range.startContainer;
        if (container === body) {
          const child = body.childNodes[range.startOffset] || body.lastChild;
          const paragraph = child?.nodeType === Node.ELEMENT_NODE
            ? (child.matches(paragraphSelector) ? child : child.querySelector(paragraphSelector))
            : null;
          return paragraph ? [paragraph] : [];
        }
        const element = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
        const paragraph = element?.closest(paragraphSelector);
        return paragraph && paragraph !== body && body.contains(paragraph) ? [paragraph] : [];
      }
      const blocks = Array.from(body.querySelectorAll(paragraphSelector)).filter((block) => range.intersectsNode(block));
      return blocks.filter((block) => !blocks.some((other) => block !== other && block.contains(other)));
    }

    const updateRuler = wireParagraphRuler(ruler.querySelector(".imaging-ruler-scale"), () => {
      rememberSelection();
      if (savedRange && body.contains(savedRange.commonAncestorContainer)) {
        return selectedParagraphs(savedRange).filter((block) => !block.closest("table"));
      }
      const first = Array.from(body.querySelectorAll(paragraphSelector)).find((block) => !block.closest("table"));
      return first ? [first] : [];
    }, requestPagination);

    function updateCount() {
      requestPagination();
      updateRuler();
      // Count text without copying embedded picture data on every keystroke.
      const words = body.innerText.trim().match(/\S+/g)?.length || 0;
      count.textContent = `${words} ${words === 1 ? "word" : "words"}`;
      findOffset = 0;
      searchResult.textContent = "";
    }

    function updateActiveControls() {
      const activeBlock = String(document.queryCommandValue("formatBlock") || "").toLowerCase();
      const style = ["h1", "h2", "h3", "blockquote"].includes(activeBlock) ? activeBlock : "p";
      ribbon.querySelectorAll("[data-editor-command][aria-pressed]").forEach((button) => {
        const selected = button.dataset.editorCommand === "formatBlock"
          ? button.dataset.editorValue === style
          : document.queryCommandState(button.dataset.editorCommand);
        button.setAttribute("aria-pressed", String(selected));
      });
      const font = editor.querySelector("#imagingEditorFont");
      const fontName = String(document.queryCommandValue("fontName") || "").replace(/['"]/g, "").toLowerCase();
      const activeFont = Array.from(font.options).find((option) => option.value.toLowerCase() === fontName);
      if (activeFont) font.value = activeFont.value;
      const size = document.queryCommandValue("fontSize");
      if (/^[1-7]$/.test(size)) editor.querySelector("#imagingEditorFontSize").value = size;
    }

    function command(name, value = null) {
      restoreSelection();
      if (name === "backColor") document.execCommand("styleWithCSS", false, true);
      document.execCommand(name, false, value);
      if (name === "backColor") document.execCommand("styleWithCSS", false, false);
      rememberSelection();
      updateCount();
      updateActiveControls();
    }

    function changeTab(tab) {
      ribbon.querySelectorAll("[data-ribbon-tab]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.ribbonTab === tab));
      });
      ribbon.querySelectorAll("[data-ribbon-panel]").forEach((panel) => {
        panel.hidden = panel.dataset.ribbonPanel !== tab;
      });
    }

    function insertPageBreak() {
      restoreSelection();
      prepareForEdit();
      document.execCommand("insertHTML", false, '<hr data-page-break="true" contenteditable="false"><p><br></p>');
      rememberSelection();
      updateCount();
    }

    function deletePrecedingPageBreak(event) {
      const selection = window.getSelection();
      if (!selection.isCollapsed || !selection.rangeCount || !body.contains(selection.anchorNode)) return;

      const range = selection.getRangeAt(0);
      let container = range.startContainer;
      if (container.nodeType === Node.TEXT_NODE && range.startOffset > 0) return;
      let previous = container.childNodes[range.startOffset - 1];
      while (container !== body || previous) {
        if (previous) {
          if (previous.nodeType === Node.TEXT_NODE && !previous.length) {
            previous = previous.previousSibling;
            continue;
          }
          if (previous.nodeType !== Node.ELEMENT_NODE || !previous.matches("hr[data-page-break]")) return;
          event.preventDefault();
          const preceding = previous.previousSibling;
          if (preceding?.nodeType === Node.TEXT_NODE) {
            range.setStart(preceding, preceding.length);
          } else if (preceding?.nodeType === Node.ELEMENT_NODE && preceding.matches(paragraphSelector)) {
            const last = preceding.lastChild;
            if (last?.nodeType === Node.ELEMENT_NODE && last.matches("br")) range.setStartBefore(last);
            else range.setStart(preceding, preceding.childNodes.length);
          } else {
            range.setStartBefore(previous);
          }
          document.execCommand("delete");
          rememberSelection();
          updateCount();
          return;
        }
        previous = container.previousSibling;
        container = container.parentNode;
      }
    }

    function findNext() {
      const query = search.value.trim();
      if (!query) return;
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let text = "";
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        nodes.push({ node, start: text.length });
        text += node.data;
      }
      const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matches = Array.from(text.matchAll(new RegExp(literal, "giu")));
      if (!matches.length) {
        searchResult.textContent = "No matches";
        return;
      }
      const matchIndex = findOffset % matches.length;
      const match = matches[matchIndex];
      const start = nodes.find(({ node, start }) => start + node.length > match.index);
      const endIndex = match.index + match[0].length;
      const end = nodes.find(({ node, start }) => start + node.length >= endIndex);
      savedRange = document.createRange();
      savedRange.setStart(start.node, match.index - start.start);
      savedRange.setEnd(end.node, endIndex - end.start);
      restoreSelection();
      start.node.parentElement.scrollIntoView({ block: "nearest", inline: "nearest" });
      updateRuler();
      searchResult.textContent = `${matchIndex + 1} of ${matches.length}`;
      findOffset += 1;
    }

    // Keep the report selection when moving focus to selects, colours or the ribbon.
    for (const eventName of ["mouseup", "keyup", "focusout"]) {
      body.addEventListener(eventName, () => {
        rememberSelection();
        updateRuler();
        if (eventName !== "focusout") updateActiveControls();
      });
    }
    ribbon.addEventListener("pointerdown", rememberSelection);
    ribbon.querySelectorAll("[data-editor-command]").forEach((button) => {
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => command(button.dataset.editorCommand, button.dataset.editorValue || null));
    });
    ribbon.querySelectorAll("[data-ribbon-tab]").forEach((button) => button.addEventListener("click", () => changeTab(button.dataset.ribbonTab)));
    editor.querySelector('#openImagingPrintOptions')?.addEventListener('click', () => {
      changeTab('output');
      ribbon.querySelector('[data-imaging-output-letterhead]')?.focus();
    });
    const selectors = {
      imagingEditorFont: "fontName", imagingEditorFontSize: "fontSize",
      imagingEditorTextColor: "foreColor", imagingEditorHighlight: "backColor",
    };
    for (const [id, name] of Object.entries(selectors)) {
      editor.querySelector(`#${id}`).addEventListener("change", (event) => {
        command(name, event.target.value);
      });
    }
    function formatParagraphs(property, value) {
      const range = restoreSelection();
      const blocks = selectedParagraphs(range);
      if (!blocks.length) {
        document.execCommand("formatBlock", false, "p");
        const block = window.getSelection().anchorNode?.parentElement?.closest("p");
        if (block && body.contains(block)) blocks.push(block);
      }
      blocks.forEach((block) => { block.style[property] = value; });
      rememberSelection();
      requestPagination();
    }
    editor.querySelector("#imagingEditorLineHeight").addEventListener("change", (event) => {
      formatParagraphs("lineHeight", event.target.value);
    });
    editor.querySelector("#imagingEditorCustomSize").addEventListener("change", (event) => {
      const size = event.target.valueAsNumber;
      if (event.target.validity.valid && Number.isFinite(size)) formatParagraphs("fontSize", `${size}pt`);
    });
    const sizeControl = (id, max) => {
      const value = Math.trunc(Number(editor.querySelector(`#${id}`).value));
      return Math.max(1, Math.min(max, value || 1));
    };
    editor.querySelector("#insertImagingEditorTable").addEventListener("click", () => {
      const cells = "<td><br></td>".repeat(sizeControl("imagingTableColumns", 12));
      const rows = `<tr>${cells}</tr>`.repeat(sizeControl("imagingTableRows", 30));
      command("insertHTML", `<table><tbody>${rows}</tbody></table><p><br></p>`);
    });
    editor.querySelector("#insertImagingPageBreak").addEventListener("click", insertPageBreak);
    function fitOrZoom() {
      const availableWidth = surface.clientWidth - 32;
      if (availableWidth <= 0 || page.offsetWidth <= 0) return;
      const scale = zoom.value === "fit" ? Math.min(1, availableWidth / page.offsetWidth) : Number(zoom.value);
      surface.style.setProperty("--report-zoom", scale.toFixed(4));
      requestPagination();
    }
    zoom.addEventListener("change", fitOrZoom);
    const rulerToggle = editor.querySelector("#toggleImagingRuler");
    rulerToggle.addEventListener("click", () => {
      ruler.hidden = !ruler.hidden;
      rulerToggle.setAttribute("aria-pressed", String(!ruler.hidden));
    });
    state.resizeObserver = new ResizeObserver(fitOrZoom);
    state.resizeObserver.observe(surface);
    fitOrZoom();
    editor.querySelector("#imagingEditorFindNext").addEventListener("click", findNext);
    search.addEventListener("input", () => { findOffset = 0; searchResult.textContent = ""; });
    search.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); findNext(); }
    });
    body.addEventListener("input", updateCount);
    const pasteWarning = "A picture could not be pasted. Copy the missing picture separately as a PNG or JPEG and paste it into the report.";
    body.addEventListener("error", event => {
      if (event.target.matches?.('img') && !event.target.closest('[data-imaging-signature-block]')) feedback.textContent = pasteWarning;
    }, true);
    body.addEventListener("paste", async (event) => {
      const clipboard = event.clipboardData;
      if (!clipboard) return;
      event.preventDefault();
      if (pastingBodies.has(body)) return;
      rememberSelection();
      const bookmark = savedRange?.cloneRange();
      // Clipboard access expires when the event returns. Capture all formats
      // now, before waiting for the desktop bridge or reading image files.
      const markup = clipboard.getData("text/html");
      const plain = clipboard.getData("text/plain");
      const rtf = clipboard.getData("text/rtf") || clipboard.getData("application/rtf");
      const files = clipboard.files?.length
        ? Array.from(clipboard.files).filter(file => /^image\//i.test(file.type))
        : Array.from(clipboard.items || []).filter(item => /^image\//i.test(item.type)).map(item => item.getAsFile()).filter(Boolean);
      const nativePaste = !rtf && /<(?:table|img|v:imagedata)\b/i.test(markup) && window.labLmsDesktop?.takeWordPaste?.();
      pastingBodies.add(body);
      try {
        let pictures = wordPictures(nativePaste ? await nativePaste : rtf);
        const status = {};
        if (files.length && (!pictures.length || pictures.includes(null))) {
          if (files.length > 32 || files.reduce((sum, file) => sum + file.size, 0) > MAX_IMAGE_DATA) {
            status.missing = true;
          } else {
            const fileImages = await Promise.all(files.map(readClipboardImage));
            if (!pictures.length) pictures = fileImages;
            else if (fileImages.length === pictures.length) pictures = pictures.map((pic, i) => pic || fileImages[i]);
          }
        }
        if (!body.isConnected) return;
        savedRange = bookmark;
        // A standalone picture copied from Word or a screenshot may have no HTML.
        const pictureOnly = !plain.replace(/[\s\ufffc]/g, '') || (files.length === 1 && plain === files[0].name);
        const source = markup || (pictureOnly && pictures.length ? '<img>'.repeat(pictures.length) : '');
        const safe = source && preparePastedMarkup(source, pictures, status);
        if (safe) command("insertHTML", safe);
        else if (plain) command("insertText", plain);
        if (status.missing || (!source && pictures.length)) feedback.textContent = pasteWarning;
        else if (feedback.textContent === pasteWarning) feedback.textContent = "";
      } catch {
        feedback.textContent = "Could not paste this content. Try copying the text and pictures separately.";
      } finally {
        pastingBodies.delete(body);
      }
    });
    body.addEventListener("drop", (event) => event.preventDefault());
    body.addEventListener("keydown", (event) => {
      if (event.isComposing || !["Backspace", "Delete", "Enter"].includes(event.key)) return;
      prepareForEdit();
      if (event.key === "Backspace" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        deletePrecedingPageBreak(event);
      }
    });
    body.addEventListener("beforeinput", (event) => {
      if (event.isComposing || !/^(?:delete|insertParagraph|insertLineBreak)/.test(event.inputType)) return;
      prepareForEdit();
      if (event.cancelable && event.inputType === "deleteContentBackward") deletePrecedingPageBreak(event);
    });
    function handleShortcut(event) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        saveReport(state.report?.status === "finalized" ? "finalized" : "draft");
      } else if (key === "p" && state.reportOutput.print) {
        event.preventDefault();
        changeTab('output');
        ribbon.querySelector('[data-imaging-output-letterhead]')?.focus();
      } else if (key === "f") {
        event.preventDefault();
        changeTab("view");
        search.focus();
      } else if (key === "enter" && body.contains(event.target)) {
        event.preventDefault();
        insertPageBreak();
      }
    }
    ribbon.addEventListener("keydown", handleShortcut);
    body.addEventListener("keydown", handleShortcut);
    editor.querySelector("#saveImagingTextDraft").addEventListener("click", () => saveReport("draft"));
    editor.querySelector("#finalizeImagingTextReport").addEventListener("click", () => saveReport("finalized"));
    editor.querySelector('#imagingReportDoctors')?.addEventListener('change', updateSignatureBlock);
    const feedback = editor.querySelector("#imagingTextReportMessage");
    bindLetterheadDisplay(ribbon, page, state.editorHeader);
    bindReportOutput(ribbon, () => outputSnapshot(body), feedback);
    editor.querySelector("#previewImagingTextReport")?.addEventListener("click", () => {
      openReportPreview(layout, outputSnapshot(body), ribbon.querySelector("[data-imaging-output-letterhead]")?.value || "");
    });
    updateSignatureBlock();
    updateCount();
  }

  function renderEditor() {
    const editor = document.getElementById("imagingReportEditor");
    if (!editor || !state.study || !state.editorHeader) return;
    const study = state.study;
    const report = state.report || {};
    const header = state.editorHeader;
    const letterhead = letterheadLayout(header);
    const hasSavedPadSpacing = header.reportHeaderSpaceMm != null && header.reportFooterSpaceMm != null;
    const status = report.status === "finalized" ? "Finalized" : (report.id ? "Draft" : "New report");
    const bodyMarkup = editorMarkup(report.reportText);
    const patientHeader = buildImagingPatientHeader({
      study, businessName: header.businessName, qrCodeDataUrl: header.qrCodeDataUrl,
      barcodeDataUrl: header.barcodeDataUrl, receivedAt: report.receivedAt, reportedAt: report.reportedAt || (report.status === "finalized" ? report.finalizedAt : new Date()),
    });
    editor.innerHTML = `
      <div class="imaging-editor-status"><span id="imagingEditorStatus" class="status-pill ${report.status === "finalized" ? "done" : "pending"}">${status}</span>${document.getElementById("diagnosticModalityFilter") ? `<strong>${escapeHtml(study.test_name)}</strong>` : ""}<span id="imagingTextReportMessage" role="status"></span></div>
      ${hasSavedPadSpacing ? "" : '<p class="imaging-pad-layout-warning" role="status">The server sent no saved pad spacing. Restart LabShield Server and reopen this report to apply Business Settings.</p>'}
      <fieldset class="imaging-doctor-selection"><legend>Reporting doctor signatures</legend><small>Select the signatures appropriate for this report.</small><div id="imagingReportDoctors" class="imaging-doctor-choices">${doctorChoicesMarkup()}</div></fieldset>
      <div class="inline-grid"><label class="field"><span>Received on</span><input type="datetime-local" id="imagingReceivedAt" data-auto="${report.receivedAt ? 'false' : 'true'}" value="${escapeHtml(reportDateInputValue(report.receivedAt || study.registered_at))}"></label><label class="field"><span>Reported on</span><input type="datetime-local" id="imagingReportedAt" data-auto="${report.reportedAt ? 'false' : 'true'}" value="${escapeHtml(reportDateInputValue(report.reportedAt || (report.status === 'finalized' ? report.finalizedAt : new Date())))}"></label></div>
      <p class="helper">Defaults to the registration and reporting times. You can edit either date.</p>
      ${renderRibbon()}
      <div class="imaging-editor-surface">
      <div class="imaging-editor-ruler" role="group" aria-label="Paragraph indents"><div class="imaging-ruler-scale">
        ${Array.from({ length: 18 }, (_, index) => `<span class="imaging-ruler-number" aria-hidden="true" style="left:${(index + 1) * 10}mm">${index + 1}</span>`).join("")}
        <span role="slider" data-ruler-indent="first" aria-label="First-line indent" title="First-line indent"></span>
        <span role="slider" data-ruler-indent="left" aria-label="Left indent" title="Left indent"></span>
        <span role="slider" data-ruler-indent="right" aria-label="Right indent" title="Right indent"></span>
      </div></div>
      <div id="imagingWordDocument" class="imaging-word-document imaging-letterhead-sheet imaging-editor-paginated${header.defaultReportIncludesLetterhead === false ? " imaging-hide-letterhead" : ""}" style="${letterhead.style}">
        ${letterhead.artwork}
        <div class="imaging-editor-paper-layer" aria-hidden="true"></div>
        ${patientHeader}
        <div id="imagingTextReportBody" class="imaging-editable-report" contenteditable="true" role="textbox" aria-label="Report body" aria-multiline="true" spellcheck="true">${bodyMarkup}</div>
      </div>
      </div>
      <div class="imaging-editor-footer"><span>A4 · <span id="imagingEditorPageCount">1 page</span></span><span id="imagingEditorWordCount"></span></div>`;
    syncSaveControls(editor);
    wireEditor(editor, letterhead);
    const updateDates = () => {
      const dates = imagingReportDates(editor);
      editor.querySelector('[data-imaging-received-label]').textContent = dates.receivedAt ? 'Received on:' : 'Registered on:';
      editor.querySelector('[data-imaging-received-at]').textContent = formatPatientHeaderDate(dates.receivedAt || study.registered_at);
      editor.querySelector('[data-imaging-reported-at]').textContent = formatPatientHeaderDate(dates.reportedAt || (state.report?.status === 'finalized' ? state.report.finalizedAt : null));
    };
    for (const id of ['#imagingReceivedAt', '#imagingReportedAt']) editor.querySelector(id).addEventListener('change', event => { event.target.dataset.auto = event.target.value ? 'false' : 'true'; updateDates(); });
  }

  function imagingReportDates(editor, forSave = false) {
    const convert = id => { const input = editor.querySelector(id); const value = input?.value; return value && !(forSave && input.dataset.auto === 'true') ? new Date(value).toISOString() : null; };
    return { receivedAt: convert('#imagingReceivedAt'), reportedAt: convert('#imagingReportedAt') };
  }

  function syncSaveControls(editor) {
    const finalized = state.report?.status === "finalized";
    const draftButton = editor.querySelector("#saveImagingTextDraft");
    const finalButton = editor.querySelector("#finalizeImagingTextReport");
    draftButton.hidden = finalized;
    draftButton.disabled = false;
    finalButton.disabled = false;
    finalButton.textContent = finalized ? "Save final changes" : "Finalize report";
    const shareButton = editor.querySelector('[data-imaging-output="whatsapp"]');
    if (shareButton) shareButton.disabled = !finalized || shareButton.dataset.busy === "true";
    const badge = editor.querySelector("#imagingEditorStatus");
    badge.classList.toggle("done", finalized);
    badge.classList.toggle("pending", !finalized);
    badge.textContent = finalized ? "Finalized" : (state.report?.id ? "Draft" : "New report");
  }

  async function saveReport(status) {
    const editor = document.getElementById("imagingReportEditor");
    const body = editor?.querySelector("#imagingTextReportBody");
    const study = state.study;
    if (!study || !body || savingBodies.has(body)) return;

    const message = editor.querySelector("#imagingTextReportMessage");
    if (pastingBodies.has(body)) {
      message.textContent = "Wait for the paste to finish before saving.";
      return;
    }
    const originalMarkup = reportBodyMarkup(body);
    const reportText = encodeMarkup(originalMarkup);
    const reportDoctorSelections = Array.from(editor.querySelectorAll('[data-imaging-doctor]:checked'), input => input.value);
    const dates = imagingReportDates(editor, true);
    if (!reportFits(reportText)) {
      message.textContent = "This report is too large to save. Reduce the picture size or shorten the text.";
      return;
    }
    if (status === "finalized" && !reportText) {
      message.textContent = "Enter the report before finalizing it.";
      return;
    }
    savingBodies.add(body);
    editor.querySelector('.imaging-doctor-selection').disabled = true;
    editor.querySelector("#saveImagingTextDraft").disabled = true;
    editor.querySelector("#finalizeImagingTextReport").disabled = true;
    message.textContent = status === "finalized" ? "Saving final report…" : "Saving draft…";
    try {
      const data = await API.request(`/api/visits/tests/${study.id || study.visit_test_id}/imaging-text-report`, { method: "PUT", body: JSON.stringify({ title: state.report?.title || "", reportText, status, reportDoctorSelections, ...dates }) });
      if (state.study === study) {
        const currentSelections = Array.from(editor.querySelectorAll('[data-imaging-doctor]:checked'), input => input.value);
        const unchanged = JSON.stringify(currentSelections) === JSON.stringify(reportDoctorSelections);
        state.report = data.report;
        if (unchanged) editor.querySelector('#imagingReportDoctors').innerHTML = doctorChoicesMarkup();
        const finalized = data.report.status === "finalized";
        const reportedInput = editor.querySelector('#imagingReportedAt');
        if (finalized && reportedInput.dataset.auto === 'true') reportedInput.value = reportDateInputValue(data.report.finalizedAt);
        editor.querySelector("[data-imaging-reported-at]").textContent = formatPatientHeaderDate(dates.reportedAt || (finalized ? data.report.finalizedAt : null));
        if (reportBodyMarkup(body) !== originalMarkup) {
          message.textContent = "Saved. Changes made during the save are still unsaved.";
        } else {
          message.textContent = finalized ? "Final report saved." : "Draft saved.";
        }
      }
      await loadPendingReports();
      if (typeof window.refreshImagingQueue === "function") window.refreshImagingQueue();
    } catch (error) {
      message.textContent = error.message || "Could not save the report.";
    } finally {
      savingBodies.delete(body);
      editor.querySelector('.imaging-doctor-selection').disabled = false;
      if (state.study === study) syncSaveControls(editor);
    }
  }

  function outputSnapshot(body) {
    return {
      studyId: state.study.id || state.study.visit_test_id,
      visitId: state.study.visit_id,
      access: state.reportOutput,
      header: state.editorHeader,
      finalized: state.report?.status === "finalized",
      reportText: encodeMarkup(reportBodyMarkup(body)),
      reportDoctorSelections: Array.from(document.querySelectorAll('#imagingReportDoctors [data-imaging-doctor]:checked'), input => input.value),
      ...imagingReportDates(document.getElementById('imagingReportEditor')),
    };
  }

  function selectedLetterhead(choice) {
    if (choice === "with") return true;
    if (choice === "without") return false;
    return null;
  }

  function bindLetterheadDisplay(container, sheet, header) {
    const choice = container.querySelector("[data-imaging-output-letterhead]");
    const update = () => {
      const show = selectedLetterhead(choice?.value) ?? (header.defaultReportIncludesLetterhead !== false);
      sheet.classList.toggle("imaging-hide-letterhead", !show);
    };
    choice?.addEventListener("change", update);
    update();
  }

  function bindReportOutput(container, getSnapshot, feedback) {
    const choice = container.querySelector("[data-imaging-output-letterhead]");
    container.querySelectorAll("[data-imaging-output]").forEach((button) => {
      button.addEventListener("click", async () => {
        const snapshot = getSnapshot();
        const action = button.dataset.imagingOutput;
        if (!snapshot.access[action] || button.disabled) return;
      const includeLetterhead = selectedLetterhead(choice.value);
        button.dataset.busy = "true";
        button.disabled = true;
        feedback.textContent = "Preparing report…";
        let popup = null;
        try {
          if (action !== "download") {
            popup = window.open("", "_blank", action === "print" ? "width=900,height=800" : "");
            if (!popup) throw new Error("Allow popups to continue with this report action.");
          }
          const output = await API.request(`/api/visits/tests/${snapshot.studyId}/imaging-text-report/output`, {
            method: "POST",
            body: JSON.stringify({ action, includeLetterhead, reportText: snapshot.reportText, reportDoctorSelections: snapshot.reportDoctorSelections, receivedAt: snapshot.receivedAt, reportedAt: snapshot.reportedAt }),
          });
          if (action === "print") {
            await printAuthorizedReport(popup, output.html);
            feedback.textContent = "Print dialog opened.";
            return;
          }

          let shareUrl = "";
          if (output.whatsapp) {
            const { phone, patientName, billNo, reportUrl } = output.whatsapp;
            const entered = phone || window.prompt("Enter the patient's WhatsApp phone number.", "");
            if (!entered) { popup.close(); feedback.textContent = ""; return; }
            let digits = entered.replace(/\D/g, "");
            if (digits.length === 10) digits = `91${digits}`;
            else if (digits.length === 11 && digits.startsWith("0")) digits = `91${digits.slice(1)}`;
            if (digits.length < 7 || digits.length > 15) throw new Error("Enter a valid WhatsApp phone number.");
            const message = `Dear ${patientName || "Patient"},\nYour report for ${billNo} is ready.\nView it securely here: ${reportUrl}`;
            shareUrl = `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
          }

          const saved = window.labLmsDesktop?.saveReportPdf
            ? await window.labLmsDesktop.saveReportPdf(output.html, output.fileName)
            : await downloadImagingBrowserPdf(output);
          if (saved?.canceled) { popup?.close(); feedback.textContent = ""; return; }
          if (shareUrl) {
            await API.request(`/api/visits/${snapshot.visitId}/report-share-status`);
            popup.opener = null;
            popup.location.replace(shareUrl);
            feedback.textContent = "PDF saved. Attach it in the WhatsApp chat.";
          } else {
            feedback.textContent = "Report PDF saved.";
          }
        } catch (error) {
          popup?.close();
          feedback.textContent = error.message || "Unable to prepare this report.";
        } finally {
          delete button.dataset.busy;
          button.disabled = false;
        }
      });
    });
  }

  async function printAuthorizedReport(popup, markup) {
    popup.document.open();
    popup.document.write(markup);
    popup.document.close();
    await waitForReportAssets(popup.document);
    popup.focus();
    popup.print();
  }

  function waitForReportAssets(doc) {
    return Promise.race([
      Promise.all([doc.fonts?.ready, ...Array.from(doc.images, (image) => image.decode().catch(() => {}))]),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  }

  function loadBrowserPdfTools() {
    if (typeof html2pdf === "function") return Promise.resolve();
    if (browserPdfTools) return browserPdfTools;
    browserPdfTools = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js";
      script.integrity = "sha384-Yv5O+t3uE3hunW8uyrbpPW3iw6/5/Y7HitWJBLgqfMoA36NogMmy+8wWZMpn3HWc";
      script.crossOrigin = "anonymous";
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        browserPdfTools = null;
        reject(new Error("PDF tools could not load. Check your internet connection and try again."));
      };
      document.head.append(script);
    });
    return browserPdfTools;
  }

  function imagingPageFragment(body, pageIndex, markerSelector) {
    // Trim a clone at the measured page boundaries to preserve surrounding
    // table and paragraph markup when a block continues on the next page.
    const chunk = body.cloneNode(true);
    const markers = chunk.querySelectorAll(markerSelector);
    const owner = body.ownerDocument;
    if (markers[pageIndex]) {
      const range = owner.createRange();
      range.setStartBefore(markers[pageIndex]);
      range.setEnd(chunk, chunk.childNodes.length);
      range.deleteContents();
    }
    if (pageIndex > 0) {
      const range = owner.createRange();
      range.setStart(chunk, 0);
      range.setEndAfter(markers[pageIndex - 1]);
      range.deleteContents();
    }
    chunk.querySelectorAll(`${markerSelector},hr[data-page-break]`).forEach((node) => node.remove());
    return chunk;
  }

  async function downloadImagingBrowserPdf({ html, fileName, layout }) {
    await loadBrowserPdfTools();
    const iframe = document.createElement("iframe");
    iframe.style.cssText = "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:none";
    const finishExport = beginBrowserPdfExport();
    document.body.append(iframe);
    try {
      const doc = iframe.contentDocument;
      doc.open();
      doc.write(html);
      doc.close();
      const style = doc.createElement("style");
      style.textContent = `
        .imaging-standalone-preview { margin:0; padding:0; background:white; }
        .imaging-browser-pdf-body { display:flow-root; }
        .imaging-browser-pdf-body span[data-imaging-page-spacer] { display:block; }
        .imaging-browser-pdf-body tr[data-imaging-page-spacer] td { padding:0; border:0; }
        .imaging-browser-pdf-body hr[data-page-break] { visibility:hidden; height:0; border:0; margin:0; }
        .report-generated-page { position:relative; width:210mm; height:297mm; overflow:hidden; background:white; padding:var(--imaging-letterhead-header) 14mm var(--imaging-letterhead-footer); }
        .report-generated-content { display:flow-root; height:100%; }
        .report-generated-page > .letterhead-background { position:absolute; inset:0; width:210mm; height:297mm; }
      `;
      doc.head.append(style);
      const page = doc.querySelector(".imaging-letterhead-sheet");
      const patientHeader = page.querySelector(".imaging-blood-patient-header");
      const article = page.querySelector(".content");
      const artwork = page.querySelector(".imaging-letterhead-artwork");
      const body = doc.createElement("div");
      body.className = "imaging-browser-pdf-body";
      body.append(article);
      const layer = doc.createElement("div");
      layer.className = "imaging-editor-paper-layer";
      const paginationTable = page.querySelector(".imaging-sheet-pagination");
      paginationTable.replaceWith(layer, patientHeader, body);
      await waitForReportAssets(doc);
      createEditorPagination(page, body, layout).request();
      await new Promise((resolve) => doc.defaultView.requestAnimationFrame(() => doc.defaultView.requestAnimationFrame(resolve)));

      const markerSelector = "[data-imaging-page-spacer]";
      const pageCount = body.querySelectorAll(markerSelector).length + 1;
      const sheets = doc.createDocumentFragment();
      for (let index = 0; index < pageCount; index += 1) {
        const fragment = imagingPageFragment(body, index, markerSelector);
        if (index > 0 && !fragment.textContent.trim() && !fragment.querySelector("img")) continue;
        const sheet = doc.createElement("section");
      sheet.className = "report-generated-page imaging-letterhead-sheet";
        sheet.style.cssText = page.style.cssText;
        sheet.style.removeProperty("--imaging-editor-sheet-height");
        const content = doc.createElement("div");
        content.className = "report-generated-content";
        if (index === 0) content.append(patientHeader.cloneNode(true));
        content.append(fragment);
        if (artwork) {
          const pad = artwork.cloneNode(true);
          pad.className = "letterhead-background";
          sheet.append(pad);
        }
        sheet.append(content);
        sheets.append(sheet);
      }
      page.replaceWith(sheets);
      await waitForReportAssets(doc);
      await saveBrowserReportPdf(doc, {
        filename: fileName,
        margin: 0,
        image: { type: "jpeg", quality: 1 },
        html2canvas: { scale: 2, useCORS: true, logging: false, scrollY: 0, scrollX: 0, windowWidth: 794 },
        jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
      });
    } finally {
      iframe.remove();
      finishExport();
    }
  }

  function openReportPreview(layout, snapshot, letterheadChoice) {
    const page = document.getElementById("imagingWordDocument");
    if (!page) return;
    const preview = page.cloneNode(true);
    preview.removeAttribute("id");
    preview.classList.add("imaging-preview-screen-sheet");
    preview.style.removeProperty("--imaging-editor-sheet-height");
    preview.querySelector(".imaging-editor-paper-layer").replaceChildren();
    const reportBody = preview.querySelector(".imaging-editable-report");
    reportBody.removeAttribute("id");
    reportBody.removeAttribute("role");
    reportBody.removeAttribute("aria-multiline");
    reportBody.style.removeProperty("--imaging-first-page-body-height");
    reportBody.innerHTML = sanitizeMarkup(reportBodyMarkup(reportBody));
    const signature = page.querySelector('[data-imaging-signature-block]');
    const marker = reportBody.querySelector('hr[data-imaging-signature-align]');
    if (signature && marker) {
      const clone = signature.cloneNode(true);
      clone.removeAttribute('draggable'); clone.removeAttribute('tabindex'); clone.removeAttribute('title');
      marker.replaceWith(clone);
    }
    preview.querySelectorAll("[contenteditable]").forEach((element) => element.removeAttribute("contenteditable"));

    const popup = window.open("", "_blank", "width=900,height=800");
    if (!popup) return alert("Please allow popups to preview the report.");
    const styleUrl = new URL("styles/app.css", window.location.href).href;
    const reportTitle = state.study?.test_name || "Imaging report";
    popup.document.open();
    const actions = reportOutputMarkup(snapshot.access, snapshot.header, snapshot.finalized, letterheadChoice);
    popup.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(reportTitle)}</title><link rel="stylesheet" href="${escapeHtml(styleUrl)}"></head><body class="imaging-standalone-preview">${preview.outerHTML}${actions ? `<div class="imaging-preview-actions">${actions}<div class="imaging-output-message" role="status"></div></div>` : ""}</body></html>`);
    popup.addEventListener("load", () => {
      const previewPage = popup.document.querySelector(".imaging-preview-screen-sheet");
      const previewBody = previewPage.querySelector(".imaging-editable-report");
      createEditorPagination(previewPage, previewBody, layout).request();
      const controls = popup.document.querySelector(".imaging-preview-actions");
      if (controls) {
        bindLetterheadDisplay(controls, previewPage, snapshot.header);
        bindReportOutput(controls, () => snapshot, controls.querySelector(".imaging-output-message"));
      }
    }, { once: true });
    popup.document.close();
  }

  async function openImagingTextReport(study) {
    const loadingStudy = { visit_test_id: study.visit_test_id };
    state.study = loadingStudy;
    state.report = null;
    state.editorHeader = null;
    state.reportOutput = {};
    setView("report-maker", { syncHash: true }); renderEmptyEditor("Loading report editor...");
    try {
      const data = await API.request(`/api/visits/tests/${study.visit_test_id}/imaging-text-report`);
      if (state.study !== loadingStudy) return;
      if (state.allowedModalities && !state.allowedModalities.includes(data.study.modality)) {
        state.study = null;
        renderEmptyEditor("Your account no longer has access to this modality.");
        return;
      }
      state.study = data.study; state.report = data.report; state.editorHeader = data.editorHeader; state.reportDoctors = data.reportDoctors || [];
      state.reportOutput = data.reportOutput || {};
      renderEditor(); renderPendingReports();
    } catch (error) {
      if (state.study === loadingStudy) renderEmptyEditor(error.message || "Unable to load this report.");
    }
  }

  window.openImagingTextReport = openImagingTextReport;
  document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("imagingReportPatientSearch")?.addEventListener("input", renderPendingReports);
    document.querySelectorAll("[data-imaging-view]").forEach((link) => link.addEventListener("click", (event) => {
      event.preventDefault(); setView(link.dataset.imagingView, { syncHash: true });
      if (link.dataset.imagingView === "report-maker" && !state.study) renderEmptyEditor();
    }));
    document.getElementById("backToImagingQueue")?.addEventListener("click", () => setView("queue", { syncHash: true }));
    document.addEventListener("labshield:imaging-scope-changed", ({ detail }) => {
      state.pendingRequest += 1;
      state.pending = [];
      state.allowedModalities = detail.allowed;
      if (state.study?.modality && !state.allowedModalities.includes(state.study.modality)) {
        state.study = null;
        state.report = null;
        state.editorHeader = null;
        state.reportOutput = {};
        renderEmptyEditor("Your account no longer has access to this modality.");
      }
      const maker = document.querySelector("[data-imaging-panel='report-maker']");
      if (maker && !maker.hidden) loadPendingReports();
    });
    const initial = window.location.hash.slice(1);
    setView(initial === "report-maker" || (initial === "overview" && document.querySelector("[data-imaging-panel='overview']")) ? initial : "queue");
    renderEmptyEditor();
  });
})();
