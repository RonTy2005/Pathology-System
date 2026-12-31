function escapeAdditionalReportHtml(value = "") {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const RICH_PREFIX = 'LABSHIELD-RICH-1:';
function parseAdditionalReportText(value) {
  const text = String(value || '');
  if (text.startsWith(RICH_PREFIX)) {
    try {
      const parts = JSON.parse(text.slice(RICH_PREFIX.length));
      if (Array.isArray(parts) && parts.every(part => Array.isArray(part) && typeof part[0] === 'string' && typeof part[1] === 'boolean')) return parts;
    } catch (_) { /* Treat invalid and old records as plain text. */ }
  }
  return [[text, false]];
}
function renderAdditionalReportText(value) {
  return parseAdditionalReportText(value).map(([text, bold]) => bold ? `<strong>${escapeAdditionalReportHtml(text)}</strong>` : escapeAdditionalReportHtml(text)).join('');
}
function joinAdditionNotes(notes) {
  const parts = [];
  for (const note of notes) {
    if (parts.length) parts.push(['\n\n', false]);
    parts.push(...parseAdditionalReportText(note));
  }
  return parts.some(part => part[1]) ? RICH_PREFIX + JSON.stringify(parts) : parts.map(part => part[0]).join('');
}

function parseAdditionalReportRows(value) {
  let rows = value;
  if (typeof rows === "string") {
    try {
      rows = JSON.parse(rows);
    } catch {
      rows = [];
    }
  }
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 50).map((row) => ({
    investigation: String(row?.investigation ?? ""),
    result: String(row?.result ?? ""),
    referenceValue: String(row?.referenceValue ?? ""),
    unit: String(row?.unit ?? ""),
  })).filter((row) => Object.values(row).some((field) => field.trim()));
}

function renderAdditionalRows(rows) {
  return rows.map((row) => `<tr data-additional-report-row><td>${escapeAdditionalReportHtml(row.investigation)}</td><td>${escapeAdditionalReportHtml(row.result)}</td><td>${escapeAdditionalReportHtml(row.referenceValue)}</td><td>${escapeAdditionalReportHtml(row.unit)}</td></tr>`).join("");
}

function reportAdditionBlocks(test) {
  let blocks = test.additional_report_blocks_json;
  if (typeof blocks === 'string') {
    try { blocks = JSON.parse(blocks); } catch { blocks = null; }
  }
  if (Array.isArray(blocks) && blocks.length) return blocks;
  const rows = parseAdditionalReportRows(test.additional_report_rows_json);
  const text = String(test.additional_report_text || '');
  return [...(rows.length ? [{rows}] : []), ...(text.trim() ? [{text}] : [])];
}

function combinedAdditionBlocks(tests) {
  return tests.flatMap(test => {
    const blocks = reportAdditionBlocks(test);
    if (!blocks.length) return [];
    return [{ text: `${test.name}:` }, ...blocks];
  });
}

function renderBlockRows(blocks, differential = false) {
  return blocks.map(block => block.rows ? renderAdditionalRows(block.rows)
    : `<tr ${differential ? 'data-differential-note' : 'data-additional-report-text'}><td colspan="4"><div class="additional-report-text"><p>${renderAdditionalReportText(block.text)}</p></div></td></tr>`
  ).join('');
}

function differentialContent(json) {
  if (!json) return '';
  let addition;
  try { addition = JSON.parse(json); } catch { return ''; }
  return renderBlockRows(reportAdditionBlocks({
    additional_report_blocks_json: addition?.blocks,
    additional_report_text: addition?.text,
    additional_report_rows_json: addition?.rows,
  }), true);
}

function appendAdditionalReportText(html, tests = []) {
  if (tests.length !== 1) return html;
  const blocks = reportAdditionBlocks(tests[0] || {});
  if (!blocks.length) return html;
  const contentStart = html.search(/<div\b[^>]*class=["'][^"']*\bmain-content\b[^"']*["'][^>]*>/i);
  const marker = html.indexOf("<!-- supplemental-report-content -->", contentStart);
  if (contentStart < 0 || marker < 0) return html;

  // Additional test rows belong in the existing result grid, not in a second
  // report table. Locate the final results table before the template notes.
  const tags = /<\/?table\b[^>]*>/gi;
  tags.lastIndex = contentStart;
  const tables = [];
  let resultTable = null;
  let tag;
  while ((tag = tags.exec(html)) && tag.index < marker) {
    if (/^<\/table/i.test(tag[0])) {
      const table = tables.pop();
      if (table?.isResultsTable) {
        resultTable = { ...table, closeStart: tag.index, closeEnd: tags.lastIndex };
      }
    } else {
      tables.push({
        openEnd: tags.lastIndex,
        isResultsTable: /\bclass=["'][^"']*\bresults-table\b[^"']*["']/i.test(tag[0]),
      });
    }
  }
  // Notes preceding a manual test span the result grid. Trailing notes stay
  // outside the grid, as they did on previously saved reports.
  let lastTableEnd = blocks.length;
  while (lastTableEnd && !blocks[lastTableEnd - 1].rows) lastTableEnd--;
  let remaining = blocks;
  let output = html;
  if (lastTableEnd && resultTable) {
    const tableBody = html.slice(resultTable.openEnd, resultTable.closeStart);
    const closeBodyIndex = tableBody.lastIndexOf("</tbody>");
    if (closeBodyIndex >= 0) {
      const rowMarkup = renderBlockRows(blocks.slice(0, lastTableEnd));
      remaining = blocks.slice(lastTableEnd);
      const insertion = resultTable.openEnd + closeBodyIndex;
      output = html.slice(0, insertion) + rowMarkup + html.slice(insertion);
    }
  }

  if (remaining.length) {
    const markup = remaining.map(({rows, text}) => rows
      ? `<div class="additional-report-rows" data-additional-report-rows><table><tbody>${renderAdditionalRows(rows)}</tbody></table></div>`
      : `<section class="additional-report-text" data-additional-report-text><p>${renderAdditionalReportText(text)}</p></section>`
    ).join('');
    let insertion = resultTable
      ? resultTable.closeEnd + (output.length - html.length)
      : marker;
    if (!resultTable || output === html) {
      const narrative = output.slice(contentStart, insertion);
      const notes = /<(?:div|section)\b[^>]*class=["'][^"']*\b[\w-]*notes\b[^"']*["'][^>]*>/i.exec(narrative);
      if (notes) insertion = contentStart + notes.index;
    }
    output = output.slice(0, insertion) + markup + output.slice(insertion);
  }
  return output;
}

module.exports = { differentialContent, appendAdditionalReportText, parseAdditionalReportRows, combinedAdditionBlocks, joinAdditionNotes };
