(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./patient-age"));
  else root.ImagingReportContent = factory(root.PatientAge);
})(typeof globalThis === "object" ? globalThis : this, function (PatientAge) {
  const RICH_PREFIX = "[[LABSHIELD_RICH]]";
  const MAX_LENGTH = 30000;
  const MAX_IMAGE_DATA = 2 * 1024 * 1024;
  const tags = new Set("p div br img span font h1 h2 h3 h4 h5 h6 strong b em i u s strike del sub sup blockquote ul ol li table thead tbody tfoot tr th td hr".split(" "));
  const aliases = { b: "strong", i: "em", strike: "s", del: "s" };
  const fontSizes = ["x-small", "small", "medium", "large", "x-large", "xx-large", "xxx-large"];
  const colorPattern = /^(?:#[\da-f]{3,8}|rgba?\([\d.,% ]+\)|black|white|red|blue|green|yellow|transparent)$/i;
  const fontSizePattern = /^(?:(?:[6-9]|[1-6]\d|7[0-2])(?:\.\d+)?(?:pt|px)|(?:xx?-|xxx-)?(?:small|large)|medium)$/i;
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

  // Only self-contained raster images can outlive the Word clipboard. Never
  // save file paths, URLs, SVG, Office objects or arbitrary attributes.
  function safeImageSource(value) {
    if (!value || value.length > MAX_IMAGE_DATA) return '';
    const match = /^data:image\/(png|jpe?g|gif|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(value);
    if (!match) return '';
    const type = match[1].toLowerCase().replace(/^jpg$/, 'jpeg');
    const data = match[2];
    const magic = { png: /^iVBORw0KGgo/, jpeg: /^\/9j\//, gif: /^R0lGOD[ld]h/, webp: /^UklGR.{6}XRUJQ/ };
    if (!magic[type].test(data)) return '';
    return 'data:image/' + type + ';base64,' + data;
  }

  // Keep the original markup limit for text reports, with a separate budget
  // for the embedded image bytes shared by save, print and download.
  function reportFits(value) {
    if (value.length <= MAX_LENGTH) return true;
    if (!value.startsWith(RICH_PREFIX) || value.length > MAX_LENGTH + MAX_IMAGE_DATA) return false;
    let images = 0;
    for (const match of value.matchAll(/<img\s+src="(data:image\/[^"]+)"/gi)) {
      if (safeImageSource(match[1])) images += match[1].length;
    }
    return images <= MAX_IMAGE_DATA && value.length - images <= MAX_LENGTH;
  }

  function imageDimension(value) {
    const match = /^(\d{1,5}(?:\.\d+)?)(px|pt|mm|cm|in)?$/i.exec(value || '');
    if (!match) return 0;
    const scale = { px: 1, pt: 96 / 72, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
    return Math.min(4096, Math.round(Number(match[1]) * scale[(match[2] || 'px').toLowerCase()]));
  }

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
        if (name !== "br" && name !== "hr" && name !== "img") safe += "</" + name + ">";
        continue;
      }
      const attrs = new Map();
      const attrPattern = /\s+([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
      for (const attr of token[0].slice(originalName.length + 1, -1).matchAll(attrPattern)) {
        attrs.set(attr[1].toLowerCase(), (attr[2] ?? attr[3] ?? attr[4] ?? "").trim());
      }
      if (name === 'img') {
        const src = safeImageSource(attrs.get('src'));
        if (!src) continue;
        const dimensions = ['width', 'height'].map(key => {
          const style = (attrs.get('style') || '').match(new RegExp('(?:^|;)\\s*' + key + '\\s*:\\s*([^;]+)', 'i'));
          const pixels = imageDimension(style?.[1].trim()) || imageDimension(attrs.get(key));
          return pixels ? ' ' + key + '="' + pixels + '"' : '';
        }).join('');
        safe += '<img src="' + src + '"' + dimensions + ' alt="">';
        continue;
      }
      if (name === "br" || name === "hr") {
        const signatureAlign = attrs.get("data-imaging-signature-align");
        safe += name === "hr" && ["left", "center", "right"].includes(signatureAlign)
          ? `<hr data-imaging-signature-align="${signatureAlign}" contenteditable="false">`
          : name === "hr" && attrs.get("data-page-break") === "true" ? '<hr data-page-break="true" contenteditable="false">' : "<" + name + ">";
        continue;
      }
      const styles = new Map();
      const cell = name === 'td' || name === 'th';
      let borderless = attrs.get('data-imaging-borderless') === 'true' || attrs.get('border') === '0';
      const addStyle = (property, value) => {
        if ((cell || name === 'table') && property === 'width' && /^(?:\d{1,3}(?:\.\d+)?(?:px|pt|mm|%|in|cm))$/i.test(value)) {
          styles.set(property, value.toLowerCase());
        } else if (cell && property === 'vertical-align' && /^(top|middle|bottom|baseline)$/i.test(value)) {
          styles.set(property, value.toLowerCase());
        } else if (cell && property === 'padding' && value.split(/\s+/).length <= 4 && value.split(/\s+/).every(v => spacingPattern.test(v))) {
          styles.set(property, value.toLowerCase());
        } else if ((cell || name === 'table') && property === 'border' && /^(none|0(?:pt|px)?)$/i.test(value)) {
          borderless = true;
        } else if (property === "font-family") {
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
      if (cell || name === 'table') {
        const width = attrs.get('width') || '';
        addStyle('width', /^\d+$/.test(width) ? width + 'px' : width);
        addStyle('vertical-align', attrs.get('valign') || '');
      }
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
      const noBorder = (cell || name === 'table') && borderless ? ' data-imaging-borderless="true"' : '';
      safe += "<" + name + style + spans + noBorder + ">";
    }
    return (safe + escapeAngles(withoutUnsafeBlocks.slice(offset))).trim();
  }

  // Word HTML usually points to a temporary file. Its RTF clipboard format
  // carries the actual picture bytes, in document order, inside \pict groups.
  function wordPictures(rtf) {
    if (!rtf || rtf.length > 8 * 1024 * 1024) return [];
    const pictures = [];
    const start = /\{\\pict\b/gi;
    const tokens = /\\([a-z]+)(-?\d*) ?|\\[^a-z]|[{}]|[\da-f\s]+|[^\\{}a-f\d\s]+/gi;
    let match, previousWasShape = false;
    while ((match = start.exec(rtf)) && pictures.length < 32) {
      const prefix = rtf.slice(Math.max(0, match.index - 40), match.index);
      const alternative = previousWasShape && /\\nonshppict\s*$/i.test(prefix);
      previousWasShape = /\\shppict\s*$/i.test(prefix);
      tokens.lastIndex = start.lastIndex;
      const props = {};
      let depth = 1, hex = '', bytes = '', type = '', token;
      while (depth && (token = tokens.exec(rtf))) {
        const word = token[1]?.toLowerCase();
        if (token[0] === '{') depth++;
        else if (token[0] === '}') depth--;
        else if (word === 'bin') {
          const length = Number(token[2]);
          if (length < 0 || length > rtf.length - tokens.lastIndex) return pictures;
          if (depth === 1 && length <= MAX_IMAGE_DATA) bytes = rtf.slice(tokens.lastIndex, tokens.lastIndex + length);
          tokens.lastIndex += length;
        } else if (depth === 1) {
          if (word === 'pngblip' || word === 'jpegblip') type = word.slice(0, -4);
          else if (word && /^pic(?:[wh]goal|scale[xy])$/.test(word)) props[word] = Number(token[2]);
          else if (!word && type && /^[\da-f\s]+$/i.test(token[0])) hex += token[0].replace(/\s/g, '');
        }
      }
      if (depth) break;
      start.lastIndex = tokens.lastIndex;
      if (!bytes && type && hex.length % 2 === 0 && hex.length <= MAX_IMAGE_DATA * 1.5) {
        for (let pos = 0; pos < hex.length; pos += 16384) {
          const chunk = hex.slice(pos, pos + 16384).match(/../g);
          bytes += String.fromCharCode(...chunk.map(pair => parseInt(pair, 16)));
        }
      }
      const src = type && bytes && !/[^\x00-\xff]/.test(bytes) && safeImageSource('data:image/' + type + ';base64,' + btoa(bytes));
      const picture = src ? {
        src, width: Math.round((props.picwgoal || 0) * (props.picscalex || 100) / 1500),
        height: Math.round((props.pichgoal || 0) * (props.picscaley || 100) / 1500),
      } : null;
      // Some Office versions include a second rendering of the same picture.
      if (alternative && pictures.length) pictures[pictures.length - 1] ||= picture;
      else pictures.push(picture);
    }
    return pictures;
  }

  function placeWordPictures(doc, pictures, status) {
    for (const node of Array.from(doc.getElementsByTagName('v:imagedata'))) {
      const img = doc.createElement('img');
      img.setAttribute('style', node.parentElement?.getAttribute('style') || '');
      img.setAttribute('src', node.getAttribute('src') || '');
      node.replaceWith(img);
    }
    // Some clipboard implementations strip file-backed <img> tags completely.
    // Only reconstruct slots when the empty table and picture counts agree.
    if (!doc.body.querySelector('img') && pictures.length) {
      const tables = Array.from(doc.body.querySelectorAll('table'))
        .filter(t => !t.textContent.trim() && !t.querySelector('table') && t.querySelector('td'));
      const cells = tables.length === pictures.length
        ? tables.map(table => table.querySelector('td'))
        : tables.flatMap(table => Array.from(table.querySelectorAll('td')));
      if (cells.length === pictures.length) {
        cells.forEach(cell => cell.replaceChildren(doc.createElement('img')));
      } else status.missing = true;
    }
    const images = Array.from(doc.body.querySelectorAll('img'));
    const unresolved = images.filter(img => !safeImageSource(img.getAttribute('src')));
    const replacements = pictures.length === images.length ? images : unresolved;
    for (const [index, img] of replacements.entries()) {
      if (safeImageSource(img.getAttribute('src'))) continue;
      const picture = replacements.length === pictures.length && pictures[index];
      if (!picture?.src || !safeImageSource(picture.src)) {
        status.missing = true;
        img.remove();
        continue;
      }
      img.setAttribute('src', picture.src);
      for (const key of ['width', 'height']) {
        if (!img.hasAttribute(key) && picture[key] > 0) img.setAttribute(key, String(picture[key]));
      }
    }
    doc.body.querySelectorAll('table').forEach(table => {
      if (!table.hasAttribute('border') && (table.classList.contains('MsoNormalTable') || table.querySelector('img'))
          && !table.querySelector('[style*="solid"],[style*="dotted"],[style*="double"]')) {
        table.setAttribute('border', '0');
      }
    });
  }

  // Word places much of the formatting in class rules and represents tabs as
  // special spans. Inline simple class rules before the shared allow-list runs.
  function preparePastedMarkup(source, pictures = [], status = {}) {
    if (typeof DOMParser === 'undefined') return sanitizeMarkup(source);
    // Use an inert document. Word often supplies a VML shape and a regular
    // HTML fallback for the same image. Keep exactly one of them.
    const doc = document.implementation.createHTMLDocument('');
    doc.documentElement.innerHTML = String(source || '').replace(/<!--\[if\s+[^\]]+\]>([\s\S]*?)<!\[endif\]-->/gi,
      (block, contents, offset, markup) => {
        if (!/<v:(?:imagedata|textbox)\b/i.test(contents)) return '';
        const following = markup.slice(offset + block.length, offset + block.length + 2048);
        return /^\s*(?:<!\[if\s+!vml\]>\s*)?(?:<span\b[^>]*>\s*)*<img\b/i.test(following) ? '' : contents;
      });
    placeWordPictures(doc, pictures, status);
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
    return text || safe.includes('<img src="data:image/') ? RICH_PREFIX + safe : "";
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
      + '<div class="imaging-patient-info">Age : ' + escape(PatientAge.format(study.age)) + '</div>'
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
    RICH_PREFIX, MAX_LENGTH, MAX_IMAGE_DATA, reportFits, safeImageSource, wordPictures, sanitizeMarkup, preparePastedMarkup, encodeMarkup, sanitizeStoredReport,
    letterheadLayout, wrapLetterheadPrintContent, buildImagingPatientHeader, formatPatientHeaderDate,
  };
});
