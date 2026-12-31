// Dates supplied by the workstation include its time zone. Check the calendar
// day separately because Date can otherwise roll e.g. February 30 into March.
function parseDisplayDate(value, label) {
  const match = typeof value === "string" && /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  const date = match && new Date(value);
  const calendar = match && new Date(match[1] + "T00:00:00Z");
  if (!match || Number.isNaN(date.getTime()) || Number.isNaN(calendar.getTime())
      || calendar.toISOString().slice(0, 10) !== match[1]) {
    const error = new Error(`Enter a valid ${label} date and time`);
    error.statusCode = 400;
    throw error;
  }
  return date.toISOString();
}

module.exports = { parseDisplayDate };
