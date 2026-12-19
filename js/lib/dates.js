// Date helpers. All roster dates are ISO strings 'YYYY-MM-DD' handled in UTC so that
// arithmetic is never affected by the viewer's time zone or daylight saving.

export const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

export function parse(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function iso(date) {
  return date.toISOString().slice(0, 10);
}

export function addDays(isoDate, n) {
  const d = parse(isoDate);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}

export function diffDays(a, b) {
  // b - a in whole days
  return Math.round((parse(b) - parse(a)) / 86400000);
}

export function dow(isoDate) {
  return parse(isoDate).getUTCDay();
}

export function range(start, end) {
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

export function todayBrisbane(now = new Date()) {
  // en-CA gives YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

// "Mon 1 Feb 2027"
export function fmt(isoDate, opts = {}) {
  const d = parse(isoDate);
  const parts = [];
  if (opts.dow !== false) parts.push(DOW_SHORT[d.getUTCDay()]);
  parts.push(String(d.getUTCDate()));
  parts.push(MONTH_SHORT[d.getUTCMonth()]);
  if (opts.year !== false) parts.push(String(d.getUTCFullYear()));
  return parts.join(' ');
}

// "1 Feb 2027" / "Mon 1 Feb to Fri 5 Feb 2027"
export function fmtRange(a, b) {
  if (a === b) return fmt(a);
  const sameYear = a.slice(0, 4) === b.slice(0, 4);
  return `${fmt(a, { year: !sameYear })} to ${fmt(b)}`;
}

export function monthKey(isoDate) {
  return isoDate.slice(0, 7);
}

export function monthsBetween(start, end) {
  const out = [];
  let y = Number(start.slice(0, 4));
  let m = Number(start.slice(5, 7));
  const ey = Number(end.slice(0, 4));
  const em = Number(end.slice(5, 7));
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return out;
}

export function daysInMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function monthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_LONG[m - 1]} ${y}`;
}

// Compress a sorted list of ISO dates into [start, end] runs of consecutive days.
export function runs(dates) {
  const sorted = [...dates].sort();
  const out = [];
  for (const d of sorted) {
    const last = out[out.length - 1];
    if (last && addDays(last[1], 1) === d) last[1] = d;
    else out.push([d, d]);
  }
  return out;
}
