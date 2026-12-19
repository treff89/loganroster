// Queensland public holidays (Holidays Act 1983 as amended), used to pre-fill the
// holiday list. The admin can edit the list in the site; this is only the default.
import { iso, addDays, dow } from './dates.js';

function easterSunday(y) {
  // Anonymous Gregorian algorithm
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(new Date(Date.UTC(y, month - 1, day)));
}

function nthWeekday(y, month, weekday, n) {
  // n-th (1-based) given weekday of month (1-12)
  let d = iso(new Date(Date.UTC(y, month - 1, 1)));
  while (dow(d) !== weekday) d = addDays(d, 1);
  return addDays(d, 7 * (n - 1));
}

export function qldHolidays(year, { brisbaneShow = false } = {}) {
  const y = year;
  const out = [];
  const add = (date, name) => out.push({ date, name });
  const pad = (n) => String(n).padStart(2, '0');
  const d = (m, day) => `${y}-${pad(m)}-${pad(day)}`;

  // New Year's Day (+ Monday if on a weekend)
  add(d(1, 1), "New Year's Day");
  if (dow(d(1, 1)) === 6) add(d(1, 3), "New Year's Day (additional)");
  if (dow(d(1, 1)) === 0) add(d(1, 2), "New Year's Day (additional)");

  // Australia Day (moves to Monday if on a weekend)
  const aus = d(1, 26);
  if (dow(aus) === 6) add(addDays(aus, 2), 'Australia Day (observed)');
  else if (dow(aus) === 0) add(addDays(aus, 1), 'Australia Day (observed)');
  else add(aus, 'Australia Day');

  const easter = easterSunday(y);
  add(addDays(easter, -2), 'Good Friday');
  add(addDays(easter, -1), 'Easter Saturday');
  add(easter, 'Easter Sunday');
  add(addDays(easter, 1), 'Easter Monday');

  // Anzac Day: 25 April, or the following Monday if 25 April is a Sunday
  const anzac = d(4, 25);
  if (dow(anzac) === 0) add(addDays(anzac, 1), 'Anzac Day (observed)');
  else add(anzac, 'Anzac Day');

  add(nthWeekday(y, 5, 1, 1), 'Labour Day');

  if (brisbaneShow) {
    // Royal Queensland Show (Brisbane area): Wednesday during the show. The show starts on the
    // first Friday in August unless that is before 5 August, then the second Friday.
    let fri = nthWeekday(y, 8, 5, 1);
    if (fri < d(8, 5)) fri = addDays(fri, 7);
    add(addDays(fri, 5), 'Royal Queensland Show (Brisbane area)');
  }

  add(nthWeekday(y, 10, 1, 1), "King's Birthday");

  const xmas = d(12, 25), boxing = d(12, 26);
  add(xmas, 'Christmas Day');
  add(boxing, 'Boxing Day');
  if (dow(xmas) === 6) { add(d(12, 27), 'Christmas Day (additional)'); add(d(12, 28), 'Boxing Day (additional)'); }
  else if (dow(xmas) === 5) add(d(12, 28), 'Boxing Day (additional)');
  else if (dow(xmas) === 0) add(d(12, 27), 'Christmas Day (additional)');

  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function holidaysBetween(start, end, opts) {
  const out = [];
  for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
    for (const h of qldHolidays(y, opts)) if (h.date >= start && h.date <= end) out.push(h);
  }
  return out;
}
