(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ImagingReportContent = factory();
})(typeof globalThis === "object" ? globalThis : this, function () {
  const RICH_PREFIX = "[[LABSHIELD_RICH]]";
  const MAX_LENGTH = 30000;
  const tags = new Set("p div br span font h1 h2 h3 h4 h5 h6 strong b em i u s strike del sub sup blockquote ul ol li table thead tbody tfoot tr th td hr".split(" "));
  const aliases = { b: "strong", i: "em", strike: "s", del: "s" };
  const fontSizes = ["x-small", "small", "medium", "large", "x-large", "xx-large", "xxx-large"];
  const colorPattern = /^(?:#[\da-f]{3,8}|rgba?\([\d.,% ]+\)|black|white|red|blue|green|yellow|transparent)$/i;
  const fontSizePattern = /^(?:(?:[89]|[1-6]\d|7[0-2])(?:\.\d+)?(?:pt|px)|(?:xx?-|xxx-)?(?:small|large)|medium)$/i;
  const lineHeightPattern = /^(?:normal|[0-4](?:\.\d{1,2})?|(?:[1-9]\d?|1\d\d)(?:\.\d+)?(?:pt|px|%))$/i;
  const spacingPattern = /^(?:0|-?(?:\d{1,3}(?:\.\d{1,3})?|\.\d{1,3})(?:px|pt|mm|cm|in|em))$/i;
  const stylePatterns = {
    "font-size": fontSizePattern,
    "font-weight": /^(?:normal|bold|[1-9]00)$/i,
    "font-style": /^(?:normal|italic|oblique)$/i,
    "text-decoration": /^(?:none|underline|line-through|underline line-through|line-through underline)$/i,
    "text-decoration-line": /^(?:none|underline|line-through|underline line-through|line-through underline)$/i,
    "text-align": /^(?:left|center|right|justify|start|end)$/i,
    "line-height": lineHeightPattern,
    "margin-left": spacingPattern,
    "margin-right": spacingPattern,
    "margin-top": spacingPattern,
    "margin-bottom": spacingPattern,
    "text-indent": spacingPattern,
    "white-space": /^(?:normal|pre|pre-wrap|pre-line)$/i,
    "tab-size": /^(?:[1-9]|1[0-6])$/,
    color: colorPattern,
    "background-color": colorPattern,
  };

  function sanitizeMarkup(source) {
    const withoutUnsafeBlocks = String(source || "")
      .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
      .replace(/<(script|style|iframe|object|svg|math|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "");
    const tokens = /<\/?([a-z][a-z0-9:-]*)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
    const escapeAngles = (text) => text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    let safe = "";
    let offset = 0;
    for (const token of withoutUnsafeBlocks.matchAll(tokens)) {
      safe += escapeAngles(withoutUnsafeBlocks.slice(offset, token.index));
      offset = token.index + token[0].length;
      const originalName = token[1].toLowerCase();
      if (!tags.has(originalName)) continue;
      const name = aliases[originalName] || (originalName === "font" ? "span" : originalName);
      if (token[0].startsWith("</")) {
        if (name !== "br" && name !== "hr") safe += "</" + name + ">";
        continue;
      }
      const attrs = new Map();
      const attrPattern = /\s+([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
      for (const attr of token[0].slice(originalName.length + 1, -1).matchAll(attrPattern)) {
        attrs.set(attr[1].toLowerCase(), (attr[2] ?? attr[3] ?? attr[4] ?? "").trim());
      }
      if (name === "br" || name === "hr") {
        const signatureAlign = attrs.get("data-imaging-signature-align");
        safe += name === "hr" && ["left", "center", "right"].includes(signatureAlign)
          ? `<hr data-imaging-signature-align="${signatureAlign}" contenteditable="false">`
          : name === "hr" && attrs.get("data-page-break") === "true" ? '<hr data-page-break="true" contenteditable="false">' : "<" + name + ">";
        continue;
      }
      const styles = new Map();
      const addStyle = (property, value) => {
        if (property === "font-family") {
          const families = value.replace(/&quot;|&#34;|&#x22;/gi, '"').replace(/&#39;|&#x27;/gi, "'").split(",").map((family) => family.trim().replace(/^['"]|['"]$/g, "").toLowerCase()).filter((family) => /^[a-z0-9][a-z0-9 _-]{0,63}$/i.test(family));
          if (families.length && families.length <= 8) styles.set(property, families.join(", "));
        } else if (property === 'margin') {
          const values = value.trim().split(/\s+/);
          if (values.length >= 1 && values.length <= 4 && values.every(item => spacingPattern.test(item))) {
            const [top, right = top, bottom = top, left = right] = values;
            for (const [side, item] of Object.entries({top, right, bottom, left})) styles.set('margin-' + side, item.toLowerCase());
          }
        } else if (Object.prototype.hasOwnProperty.call(stylePatterns, property) && stylePatterns[property].test(value)) {
          styles.set(property, value.toLowerCase());
        }
      };
      addStyle("text-align", attrs.get("align") || "");
      if (originalName === "font") {
        addStyle("font-family", attrs.get("face") || "");
        addStyle("color", attrs.get("color") || "");
        const size = Number(attrs.get("size"));
        if (Number.isInteger(size) && size >= 1 && size <= 7) addStyle("font-size", fontSizes[size - 1]);
      }
      const inlineStyle = (attrs.get("style") || "").replace(/&quot;|&#34;|&#x22;/gi, '"').replace(/&#39;|&#x27;/gi, "'");
      for (const declaration of inlineStyle.split(";")) {
        const separator = declaration.indexOf(":");
        if (separator > 0) addStyle(declaration.slice(0, separator).trim().toLowerCase(), declaration.slice(separator + 1).trim());
      }
      const style = styles.size ? ' style="' + [...styles].map(([key, value]) => key + ":" + value).join(";") + '"' : "";
      const spans = name === "td" || name === "th"
        ? ["colspan", "rowspan"].filter((key) => /^(?:[2-9]|[12]\d|30)$/.test(attrs.get(key) || "")).map((key) => " " + key + '="' + attrs.get(key) + '"').join("")
        : "";
      safe += "<" + name + style + spans + ">";
    }
    return (safe + escapeAngles(withoutUnsafeBlocks.slice(offset))).trim();
  }

  // Word places much of the formatting in class rules and represents tabs as
  // special spans. Inline simple class rules before the shared allow-list runs.
  function preparePastedMarkup(source) {
    if (typeof DOMParser === 'undefined') return sanitizeMarkup(source);
    const doc = new DOMParser().parseFromString(String(source || ''), 'text/html');
    const rules = [];
    doc.querySelectorAll('style').forEach(style => {
      const css = style.textContent.replace(/\/\*[\s\S]*?\*\//g, '');
      for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const declarations = match[2].trim();
        for (const selector of match[1].split(',')) {
          const simple = selector.trim();
          if (/^(?:[a-z][a-z0-9-]*)?\.[a-z_][\w-]*$/i.test(simple)) rules.push({ selector: simple, declarations });
        }
      }
    });
    doc.querySelectorAll('body *').forEach(element => {
      const inherited = rules.filter(rule => element.matches(rule.selector)).map(rule => rule.declarations).join(';');
      const inline = element.getAttribute('style') || '';
      if (inherited) element.setAttribute('style', inherited + ';' + inline);
      const combined = element.getAttribute('style') || '';
      if (/mso-tab-count\s*:/i.test(combined)) {
        element.textContent = '\t';
        element.setAttribute('style', (element.getAttribute('style') || '') + ';white-space:pre;tab-size:8');
      } else if (/mso-spacerun\s*:\s*yes/i.test(combined)) {
        element.textContent = element.textContent.replace(/ /g, '\u00a0');
      }
    });
    const bodyStyle = doc.body.getAttribute('style');
    return sanitizeMarkup(bodyStyle ? `<div style="${bodyStyle.replace(/"/g, '&quot;')}">${doc.body.innerHTML}</div>` : doc.body.innerHTML);
  }

  function encodeMarkup(markup) {
    const safe = sanitizeMarkup(markup);
    const text = safe.replace(/<[^>]*>/g, "").replace(/&(?:nbsp|#160|#xa0);/gi, " ").trim();
    return text ? RICH_PREFIX + safe : "";
  }

  function sanitizeStoredReport(value) {
    const stored = String(value || "").trim();
    return stored.startsWith(RICH_PREFIX) ? encodeMarkup(stored.slice(RICH_PREFIX.length)) : stored;
  }

  function letterheadLayout(settings, { followDefault = false } = {}) {
    const source = String(settings.letterheadDataUrl || "").trim();
    const hasArtwork = /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(source);

    function reportSpace(value, fallback) {
      const space = Number(value);
      return value != null && Number.isInteger(space) && space >= 0 && space <= 140 ? space : fallback;
    }
    const header = reportSpace(settings.reportHeaderSpaceMm, hasArtwork ? 50 : 12);
    const footer = Math.min(reportSpace(settings.reportFooterSpaceMm, hasArtwork ? 18 : 16), 240 - header);
    const showArtwork = hasArtwork && (!followDefault || settings.defaultReportIncludesLetterhead !== false);
    return {
      header,
      footer,
      style: "--imaging-letterhead-header:" + header + "mm;--imaging-letterhead-footer:" + footer + "mm",
      artwork: showArtwork ? '<img class="imaging-letterhead-artwork" src="' + source + '" alt="" draggable="false">' : "",
    };
  }

  function wrapLetterheadPrintContent(markup) {
    return '<table class="imaging-sheet-pagination" role="presentation">'
      + '<thead aria-hidden="true"><tr><td></td></tr></thead>'
      + '<tbody><tr><td>' + markup + '</td></tr></tbody>'
      + '<tfoot aria-hidden="true"><tr><td></td></tr></tfoot></table>';
  }

  const patientDateFormat = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true,
  });

  function formatPatientHeaderDate(value) {
    if (!value) return "-";
    // SQLite CURRENT_TIMESTAMP returns UTC without an offset.
    const timestamp = typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
      ? value.replace(" ", "T") + "Z"
      : value;
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? "-" : patientDateFormat.format(date);
  }

  function buildImagingPatientHeader({ study, businessName, qrCodeDataUrl, barcodeDataUrl, receivedAt, reportedAt }) {
    const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[character]));
    const billNo = String(study.bill_no || "");
    const patientId = billNo.split("-").pop() || study.patient_id || study.patient_code || "-";
    const collectionLocation = study.sample_source === "associate" && study.associate_name
      ? study.associate_name
      : businessName || "Your Diagnostic Centre";
    return '<table class="imaging-blood-patient-header" role="presentation">'
      + '<tbody><tr><td style="width:39%"><div class="imaging-patient-overview"><div class="imaging-patient-meta">'
      + '<div class="imaging-patient-name">' + escape(study.patient_name) + '</div>'
      + '<div class="imaging-patient-info">Age : ' + escape(study.age ?? "-") + ' Years</div>'
      + '<div class="imaging-patient-info">Sex : ' + escape(study.gender || "-") + '</div>'
      + '<div class="imaging-patient-info">PID : ' + escape(patientId) + '</div></div>'
      + (qrCodeDataUrl ? '<div class="imaging-header-qr"><img src="' + escape(qrCodeDataUrl) + '" alt="Scan to open this report"></div>' : '')
      + '</div></td><td style="width:35%"><div class="imaging-collection-heading">Sample Collected At:</div>'
      + '<div class="imaging-collection-location">' + escape(collectionLocation) + '</div>'
      + '<div class="imaging-referral">Ref. By: <strong>' + escape(study.doctor_name || "Self") + '</strong></div></td>'
      + '<td style="width:26%" class="imaging-barcode"><div>'
      + (barcodeDataUrl ? '<img src="' + escape(barcodeDataUrl) + '" alt="Bill barcode: ' + escape(billNo) + '">' : escape(billNo))
      + '</div><div class="imaging-patient-date"><strong data-imaging-received-label>' + (receivedAt ? 'Received on:' : 'Registered on:') + '</strong> <span data-imaging-received-at>' + formatPatientHeaderDate(receivedAt || study.registered_at) + '</span></div>'
      + '<div class="imaging-patient-date"><strong>Reported on:</strong> <span data-imaging-reported-at>' + formatPatientHeaderDate(reportedAt) + '</span></div>'
      + '</td></tr></tbody></table>';
  }

  return {
    RICH_PREFIX, MAX_LENGTH, sanitizeMarkup, preparePastedMarkup, encodeMarkup, sanitizeStoredReport,
    letterheadLayout, wrapLetterheadPrintContent, buildImagingPatientHeader, formatPatientHeaderDate,
  };
});
