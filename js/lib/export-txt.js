// Plain-text export and the text blocks reused in e-mails.
import { fmt, fmtRange } from './dates.js';
import { swapText } from './roster-data.js';

function pad(s, n) { s = String(s); return s.length >= n ? s : s + ' '.repeat(n - s.length); }
function lpad(s, n) { s = String(s); return s.length >= n ? s : ' '.repeat(n - s.length) + s; }

export function tallyText(data) {
  const rows = data.tally.filter((t) => t.inRoster || t.total);
  const w = Math.max(4, ...rows.map((t) => t.name.length + 1));
  const lines = [];
  lines.push(`${pad('Name', w)}  Wkday  Wkend  (wknds)  PH  Total  Share  Leave`);
  for (const t of rows) {
    lines.push(`${pad(t.name + (t.swaps.length ? '*' : ''), w)}  ${lpad(t.weekday, 5)}  ${lpad(t.weekend, 5)}  ${lpad(`(${t.weekends})`, 7)}  ${lpad(t.holiday, 2)}  ${lpad(t.total, 5)}  ${lpad(t.target.toFixed(1), 5)}  ${lpad(t.leaveDays, 5)}`);
  }
  lines.push('Wkday = Monday to Thursday; Wkend = Friday to Sunday; PH = public holidays (counted only in PH).');
  const swapLines = data.swaps.map((sw) => `* ${swapText(sw, data.byId, (d) => fmt(d))}`);
  return lines.concat(swapLines).join('\n');
}

export function buildText(data) {
  const out = [];
  out.push(`${data.dept.toUpperCase()} ON-CALL ROSTER (REGISTRARS AND PHOS)`);
  out.push(`${fmtRange(data.period.start, data.period.end)}`);
  out.push(`Version ${data.version}${data.publishedAt ? `, published ${new Date(data.publishedAt).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane', dateStyle: 'medium', timeStyle: 'short' })}` : ''}`);
  out.push('');
  let month = '';
  for (const r of data.rows) {
    const m = r.date.slice(0, 7);
    if (m !== month) {
      month = m;
      out.push('');
      out.push(new Date(r.date + 'T00:00:00Z').toLocaleString('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).toUpperCase());
    }
    const who = r.names.map((n, k) => (data.includeMobile && r.mobiles[k] ? `${n} (${r.mobiles[k]})` : n)).join(' / ') || 'Unfilled';
    const notes = [r.holiday, r.swap ? `swap ${r.swap.ref}` : null].filter(Boolean).join('; ');
    out.push(`${pad(fmt(r.date), 16)} ${who}${notes ? `   [${notes}]` : ''}`);
  }
  out.push('');
  out.push('TALLY');
  out.push(tallyText(data));
  out.push('');
  out.push('CONTACTS');
  for (const p of data.rosterPeople) out.push(`${pad(p.name, 26)} ${pad(p.mobile || '', 14)} ${p.email || ''}`);
  return out.join('\n') + '\n';
}

// "Tue 16 Mar 2027: now Blair Brook (was Alex Avery)"
export function changeLines(changes) {
  return (changes || []).map((c) => `${fmt(c.date)}: now ${c.to_name || 'unfilled'} (was ${c.from_name || 'unfilled'})`);
}
