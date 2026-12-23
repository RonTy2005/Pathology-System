const variants = [1, 2, 3].map(days => ({
  days,
  name: 'Sputum AFB (' + days + (days === 1 ? ' Day)' : ' Days)'),
  code: 'SPUTUMAFB' + days + 'D',
}));

// The billed item determines the number of rows, never the number of
// populated results or the turnaround time of an undated smear test.
function sputumAfbDays(test) {
  const code = String(test?.code || '').trim().toUpperCase();
  const variant = variants.find(item => item.code === code);
  if (variant) return variant.days;
  const name = String(test?.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return Number(/^sputumafb([123])days?$/.exec(name)?.[1] || 0);
}

function dailyFields(days) {
  return Array.from({ length: days }, (_, i) => ({
    date: 'Day ' + (i + 1) + ' date',
    result: 'Day ' + (i + 1) + ' result',
  }));
}

function sputumDates(days, visitDate) {
  const dates = {};
  if (!visitDate) return dates;
  const raw = String(visitDate);
  const date = new Date(/^\d{4}-\d\d-\d\d$/.test(raw) ? raw + 'T00:00:00'
    : /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(raw) ? raw.replace(' ', 'T') + 'Z' : raw);
  if (Number.isNaN(date.getTime())) return dates;
  for (const field of dailyFields(days)) {
    const pad = n => String(n).padStart(2, '0');
    dates[field.date] = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
    date.setDate(date.getDate() + 1);
  }
  return dates;
}

module.exports = { variants, sputumAfbDays, dailyFields, sputumDates };
